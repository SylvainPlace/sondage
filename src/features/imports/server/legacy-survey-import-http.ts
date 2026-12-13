import type { D1Database } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { isRecentAuthentication } from "@/features/auth/server/reauthentication-http";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

import { importLegacySurvey } from "./legacy-survey-import";

interface LegacySurveyImportHttpDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createBatchId?: () => string;
  createResponseId?: (rowNumber: number) => string;
  createAuditId?: () => string;
}

export function createLegacySurveyImportHandler(dependencies: LegacySurveyImportHttpDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createAuditId = dependencies.createAuditId ?? (() => `audit_${crypto.randomUUID()}`);

  return async function handleLegacySurveyImport(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const cookies = parseCookies(request.headers.get("cookie"));
    const token = cookies.get("__Host-alumni_session");
    if (!token) return unauthorized();
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return unauthorized();
    if (session.role !== "admin") {
      return Response.json({ error: { code: "admin_required" } }, { status: 403 });
    }
    if (!isRecentAuthentication(session.authenticatedAt, now())) {
      return Response.json({ error: { code: "reauthentication_required" } }, { status: 428 });
    }
    if (
      !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
    ) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }
    const body: unknown = await request.json().catch(() => null);
    if (!isValidImportBody(body)) {
      return Response.json({ error: { code: "invalid_historical_import" } }, { status: 422 });
    }
    if (new TextEncoder().encode(body.source).byteLength > 5_000_000) {
      return Response.json({ error: { code: "historical_source_too_large" } }, { status: 413 });
    }

    try {
      const report = await importLegacySurvey({
        db: dependencies.db,
        sourceName: body.sourceName,
        surveyObservedOn: body.surveyObservedOn,
        source: body.source,
        now: now(),
        createBatchId: dependencies.createBatchId,
        createResponseId: dependencies.createResponseId,
        reference: body.reference,
      });
      await dependencies.db
        .prepare(
          `INSERT INTO admin_audit_log (
             id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
           ) VALUES (?, ?, 'historical_survey.import', 'import_batch', ?, ?, ?)`,
        )
        .bind(
          createAuditId(),
          session.accountId,
          report.batchId,
          JSON.stringify({
            result: report.comparison.matchesReference === false ? "rejected" : "success",
            repeated: report.repeated === true,
            sourceSha256: report.sourceSha256,
            imported: report.imported,
            ignored: report.ignored,
            invalid: report.invalid,
          }),
          now().toISOString(),
        )
        .run();
      return Response.json(report, { status: report.repeated ? 200 : 201 });
    } catch (error: unknown) {
      return Response.json(
        {
          error: {
            code: "historical_import_failed",
            message: error instanceof Error ? error.message : "Import impossible",
          },
        },
        { status: 422 },
      );
    }
  };
}

function isValidImportBody(value: unknown): value is {
  sourceName: string;
  surveyObservedOn: string;
  source: string;
  reference?: {
    rowCount: number;
    salaryBands: Record<string, number>;
    representativeSalaryMeanEuros: number;
  };
} {
  if (!isJsonObject(value)) return false;
  if (typeof value.sourceName !== "string" || value.sourceName.trim().length === 0) return false;
  if (typeof value.source !== "string" || value.source.length === 0) return false;
  if (
    typeof value.surveyObservedOn !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(value.surveyObservedOn)
  ) {
    return false;
  }
  if (value.reference === undefined) return true;
  return (
    isJsonObject(value.reference) &&
    Number.isInteger(value.reference.rowCount) &&
    isJsonObject(value.reference.salaryBands) &&
    typeof value.reference.representativeSalaryMeanEuros === "number" &&
    Object.values(value.reference.salaryBands).every((count) => Number.isInteger(count))
  );
}

async function hasValidCsrf(
  request: Request,
  cookies: Map<string, string>,
  expectedHash: string | null,
  pepper: string,
): Promise<boolean> {
  const csrfToken = cookies.get("__Host-alumni_csrf");
  return Boolean(
    request.headers.get("origin") === new URL(request.url).origin &&
    csrfToken &&
    csrfToken === request.headers.get("x-csrf-token") &&
    expectedHash &&
    (await hashOpaqueToken(csrfToken, pepper)) === expectedHash,
  );
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of header?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator >= 0) {
      cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
    }
  }
  return cookies;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unauthorized(): Response {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}
