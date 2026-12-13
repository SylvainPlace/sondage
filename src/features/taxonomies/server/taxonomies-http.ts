import type { D1Database } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

interface TaxonomiesDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createProposalId?: () => string;
}

interface CategoryRow {
  id: string;
  kind: "domain" | "occupation" | "sector" | "benefit";
  parent_id: string | null;
  label: string;
  value_type: string | null;
  default_unit: string | null;
}

interface AliasRow {
  match_mode: "exact" | "suggestion";
  category_id: string;
  category_label: string;
}

const TAXONOMY_KINDS = new Set(["domain", "occupation", "sector", "benefit"]);

export function createTaxonomiesHandler(dependencies: TaxonomiesDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createProposalId =
    dependencies.createProposalId ?? (() => `taxonomy_proposal_${crypto.randomUUID()}`);

  return async function handleTaxonomies(request: Request): Promise<Response> {
    const token = parseCookies(request.headers.get("cookie")).get("__Host-alumni_session");
    if (!token) return unauthorized();
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return unauthorized();
    if (request.method === "POST") {
      const cookies = parseCookies(request.headers.get("cookie"));
      if (
        !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
      ) {
        return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
      }
      const body: unknown = await request.json();
      if (!isJsonObject(body) || !TAXONOMY_KINDS.has(String(body.kind))) {
        return invalidProposal("kind");
      }
      if (typeof body.rawValue !== "string" || body.rawValue.trim().length === 0) {
        return invalidProposal("rawValue");
      }
      const rawValue = body.rawValue;
      const alias = await dependencies.db
        .prepare(
          `SELECT alias.match_mode, category.id AS category_id, category.label AS category_label
           FROM taxonomy_alias AS alias
           INNER JOIN taxonomy_category AS category ON category.id = alias.category_id
           WHERE alias.kind = ? AND alias.normalized_value = ? AND category.active = 1`,
        )
        .bind(body.kind, normalizeTaxonomyValue(rawValue))
        .first<AliasRow>();
      if (alias?.match_mode === "exact") {
        return Response.json({
          resolution: {
            status: "matched",
            matchMode: "exact",
            rawValue,
            category: { id: alias.category_id, label: alias.category_label },
          },
        });
      }
      if (alias?.match_mode === "suggestion" && body.decision === undefined) {
        return Response.json({
          resolution: {
            status: "suggestion",
            rawValue,
            suggestedCategory: { id: alias.category_id, label: alias.category_label },
          },
        });
      }
      if (alias?.match_mode === "suggestion" && body.decision === "accept") {
        return Response.json({
          resolution: {
            status: "matched",
            matchMode: "confirmed_suggestion",
            rawValue,
            category: { id: alias.category_id, label: alias.category_label },
          },
        });
      }
      if (body.decision !== undefined && body.decision !== "decline") {
        return invalidProposal("decision");
      }
      const otherCategory = await dependencies.db
        .prepare(
          `SELECT id, label FROM taxonomy_category
           WHERE kind = ? AND code = 'other' AND active = 1`,
        )
        .bind(body.kind)
        .first<{ id: string; label: string }>();
      if (!otherCategory) {
        return Response.json({ error: { code: "other_category_unavailable" } }, { status: 409 });
      }
      const proposalId = createProposalId();
      await dependencies.db
        .prepare(
          `INSERT INTO taxonomy_proposal (
             id, kind, submitted_by_account_id, raw_value, normalized_value, status, submitted_at
           ) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .bind(
          proposalId,
          body.kind,
          session.accountId,
          rawValue,
          normalizeTaxonomyValue(rawValue),
          now().toISOString(),
        )
        .run();
      return Response.json(
        {
          resolution: {
            status: "proposed",
            rawValue,
            category: { id: otherCategory.id, label: otherCategory.label },
            proposalId,
          },
        },
        { status: 201 },
      );
    }
    if (request.method !== "GET") return new Response(null, { status: 405 });

    const categories = await dependencies.db
      .prepare(
        `SELECT id, kind, parent_id, label, value_type, default_unit
         FROM taxonomy_category
         WHERE active = 1
         ORDER BY sort_order, label, id`,
      )
      .all<CategoryRow>();
    const rows = categories.results;

    return Response.json({
      taxonomies: {
        domains: rows
          .filter((category) => category.kind === "domain")
          .map((domain) => ({
            id: domain.id,
            label: domain.label,
            occupations: rows
              .filter(
                (category) => category.kind === "occupation" && category.parent_id === domain.id,
              )
              .map(({ id, label }) => ({ id, label })),
          })),
        sectors: rows
          .filter((category) => category.kind === "sector")
          .map(({ id, label, parent_id }) => ({ id, label, parentId: parent_id })),
        benefits: rows
          .filter((category) => category.kind === "benefit")
          .map(({ id, label, value_type, default_unit }) => ({
            id,
            label,
            valueType: value_type,
            defaultUnit: default_unit,
          })),
      },
    });
  };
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

function normalizeTaxonomyValue(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("fr")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidProposal(field: string): Response {
  return Response.json(
    { error: { code: "invalid_taxonomy_proposal", fields: { [field]: "Valeur invalide." } } },
    { status: 422 },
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

function unauthorized(): Response {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}
