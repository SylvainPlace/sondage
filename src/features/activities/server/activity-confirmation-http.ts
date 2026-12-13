import type { D1Database } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

interface ActivityConfirmationDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createConfirmationId?: () => string;
}

export function createActivityConfirmationHandler(
  dependencies: ActivityConfirmationDependencies,
): (request: Request) => Promise<Response> {
  const now = dependencies.now ?? (() => new Date());
  const createConfirmationId =
    dependencies.createConfirmationId ?? (() => `confirmation_${crypto.randomUUID()}`);

  return async function handleConfirmation(request: Request): Promise<Response> {
    const token = parseCookies(request.headers.get("cookie")).get("__Host-alumni_session");
    if (!token) return unauthorized();
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return unauthorized();
    if (request.method !== "POST") return new Response(null, { status: 405 });

    const activityId = activityIdFromUrl(request.url);
    if (!activityId) return new Response(null, { status: 404 });
    const activity = await dependencies.db
      .prepare(
        `SELECT id, ended_on FROM professional_activity
         WHERE id = ? AND account_id = ?`,
      )
      .bind(activityId, session.accountId)
      .first<{ id: string; ended_on: string | null }>();
    if (!activity) return Response.json({ error: { code: "not_found" } }, { status: 404 });
    if (activity.ended_on !== null) return activityClosed();
    if (!(await hasValidCsrf(request, session.csrfTokenHash, dependencies.sessionPepper))) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    if (!isJsonObject(body)) return invalidConfirmation({ form: "Le formulaire est invalide." });
    if (Object.hasOwn(body, "accountId")) {
      return Response.json({ error: { code: "account_scope_forbidden" } }, { status: 400 });
    }
    const confirmedOn = body.confirmedOn ?? isoDate(now());
    if (!isIsoDate(confirmedOn)) {
      return invalidConfirmation({ confirmedOn: "Indiquez une date de confirmation valide." });
    }

    const existing = await dependencies.db
      .prepare(
        `SELECT id FROM activity_confirmation
         WHERE activity_id = ? AND confirmed_on = ?`,
      )
      .bind(activityId, confirmedOn)
      .first<{ id: string }>();
    const confirmationId = existing?.id ?? createConfirmationId();
    await dependencies.db
      .prepare(
        `INSERT INTO activity_confirmation (id, activity_id, confirmed_on, recorded_at, account_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(activity_id, confirmed_on)
         DO UPDATE SET recorded_at = excluded.recorded_at`,
      )
      .bind(confirmationId, activityId, confirmedOn, now().toISOString(), session.accountId)
      .run();

    const confirmation = await dependencies.db
      .prepare(
        `SELECT id, confirmed_on, recorded_at FROM activity_confirmation
         WHERE activity_id = ? AND confirmed_on = ?`,
      )
      .bind(activityId, confirmedOn)
      .first<{ id: string; confirmed_on: string; recorded_at: string }>();
    return Response.json(
      {
        confirmation: confirmation && {
          id: confirmation.id,
          confirmedOn: confirmation.confirmed_on,
          recordedAt: confirmation.recorded_at,
        },
      },
      { status: existing ? 200 : 201 },
    );
  };
}

function activityIdFromUrl(url: string): string | null {
  const match = new URL(url).pathname.match(/^\/api\/activities\/([^/]+)\/confirm$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

async function hasValidCsrf(
  request: Request,
  expectedHash: string | null,
  pepper: string,
): Promise<boolean> {
  const cookies = parseCookies(request.headers.get("cookie"));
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
    if (separator >= 0)
      cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function invalidConfirmation(fields: Record<string, string>): Response {
  return Response.json({ error: { code: "invalid_confirmation", fields } }, { status: 422 });
}

function unauthorized(): Response {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}

function activityClosed(): Response {
  return Response.json({ error: { code: "activity_closed" } }, { status: 409 });
}
