import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { isRecentAuthentication } from "@/features/auth/server/reauthentication-http";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

type TaxonomyKind = "domain" | "occupation" | "sector" | "benefit";

interface TaxonomyAdminDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createId?: () => string;
}

interface CategoryRow {
  id: string;
  kind: TaxonomyKind;
  parent_id: string | null;
  code: string;
  label: string;
  active: number;
}

interface ProposalRow {
  id: string;
  kind: TaxonomyKind;
  raw_value: string;
  normalized_value: string;
  status: string;
  mapped_category_id: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  review_note: string | null;
}

interface ReclassificationReference {
  entityType: string;
  table: string;
  field: string;
  example: (categoryLabel: string) => string;
}

const REFERENCES: Record<TaxonomyKind, ReclassificationReference[]> = {
  domain: [
    {
      entityType: "legacy_survey_response",
      table: "legacy_survey_response",
      field: "domain_category_id",
      example: () => "COALESCE(raw_job, 'Valeur historique')",
    },
    {
      entityType: "anonymous_contribution",
      table: "anonymous_contribution",
      field: "domain_category_id",
      example: (label) => sqlLiteral(label),
    },
  ],
  occupation: [
    {
      entityType: "professional_activity",
      table: "professional_activity",
      field: "occupation_category_id",
      example: (label) => sqlLiteral(label),
    },
    {
      entityType: "legacy_survey_response",
      table: "legacy_survey_response",
      field: "occupation_category_id",
      example: () => "COALESCE(raw_job, 'Valeur historique')",
    },
    {
      entityType: "anonymous_contribution",
      table: "anonymous_contribution",
      field: "occupation_category_id",
      example: (label) => sqlLiteral(label),
    },
  ],
  sector: [
    {
      entityType: "situation_snapshot",
      table: "situation_snapshot",
      field: "sector_category_id",
      example: (label) => sqlLiteral(label),
    },
    {
      entityType: "legacy_survey_response",
      table: "legacy_survey_response",
      field: "sector_category_id",
      example: () => "COALESCE(raw_sector, 'Valeur historique')",
    },
    {
      entityType: "anonymous_contribution",
      table: "anonymous_contribution",
      field: "sector_category_id",
      example: (label) => sqlLiteral(label),
    },
  ],
  benefit: [
    {
      entityType: "snapshot_benefit",
      table: "snapshot_benefit",
      field: "category_id",
      example: (label) => `COALESCE(raw_label, ${sqlLiteral(label)})`,
    },
  ],
};

export function createTaxonomyAdminHandler(dependencies: TaxonomyAdminDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createId = dependencies.createId ?? (() => `taxonomy_${crypto.randomUUID()}`);

  return async function handleTaxonomyAdmin(request: Request): Promise<Response> {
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
    if (session.role !== "admin") return forbidden();
    if (!isRecentAuthentication(session.authenticatedAt, now())) return reauthenticationRequired();

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/admin/taxonomies") {
      return listTaxonomies(dependencies.db, url);
    }

    if (
      !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
    ) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }

    const categoryId = pathMatch(url.pathname, /^\/api\/admin\/taxonomies\/categories\/([^/]+)$/);
    if (request.method === "PATCH" && categoryId) {
      return updateCategory(
        request,
        dependencies.db,
        categoryId,
        session.accountId,
        now(),
        createId,
      );
    }

    const proposalId = pathMatch(
      url.pathname,
      /^\/api\/admin\/taxonomies\/proposals\/([^/]+)\/decision$/,
    );
    if (request.method === "POST" && proposalId) {
      return decideProposal(
        request,
        dependencies.db,
        proposalId,
        session.accountId,
        now(),
        createId,
      );
    }

    if (
      request.method === "POST" &&
      url.pathname === "/api/admin/taxonomies/reclassifications/preview"
    ) {
      return previewReclassification(request, dependencies.db);
    }

    if (request.method === "POST" && url.pathname === "/api/admin/taxonomies/reclassifications") {
      return confirmReclassification(request, dependencies.db, session.accountId, now(), createId);
    }

    const operationId = pathMatch(
      url.pathname,
      /^\/api\/admin\/taxonomies\/reclassifications\/([^/]+)\/reversal$/,
    );
    if (request.method === "POST" && operationId) {
      return reverseReclassification(
        request,
        dependencies.db,
        operationId,
        session.accountId,
        now(),
        createId,
      );
    }

    return new Response(null, { status: 405 });
  };
}

async function listTaxonomies(db: D1Database, url: URL): Promise<Response> {
  const kind = url.searchParams.get("kind");
  if (kind !== null && !isTaxonomyKind(kind)) return invalid("kind");
  const requestedStatus = url.searchParams.get("status") ?? "pending";
  if (requestedStatus !== "pending" && requestedStatus !== "all") return invalid("status");
  const categoryResult = await db
    .prepare(
      `SELECT id, kind, parent_id, code, label, active
       FROM taxonomy_category
       WHERE (? IS NULL OR kind = ?)
       ORDER BY kind, sort_order, label`,
    )
    .bind(kind, kind)
    .all<CategoryRow>();
  const proposalResult = await db
    .prepare(
      `SELECT id, kind, raw_value, normalized_value, status, mapped_category_id,
              submitted_at, reviewed_at, review_note
       FROM taxonomy_proposal
       WHERE (? IS NULL OR kind = ?) AND (? = 'all' OR status = 'pending')
       ORDER BY submitted_at, id`,
    )
    .bind(kind, kind, requestedStatus)
    .all<ProposalRow>();
  const aliases = await db
    .prepare(
      `SELECT id, category_id, normalized_value, match_mode
       FROM taxonomy_alias ORDER BY normalized_value`,
    )
    .all<{ id: string; category_id: string; normalized_value: string; match_mode: string }>();
  const parentCategories =
    kind === "occupation"
      ? await db
          .prepare(
            `SELECT id, label FROM taxonomy_category
             WHERE kind = 'domain' AND active = 1 ORDER BY sort_order, label`,
          )
          .all<{ id: string; label: string }>()
      : { results: [] };
  const operations = await db
    .prepare(
      `SELECT id, previous_category_id, new_category_id, actor_account_id, reason,
              status, affected_count, occurred_at, reversed_by_account_id,
              reversed_at, reversal_reason
       FROM taxonomy_reclassification
       WHERE (? IS NULL OR previous_category_id IN (
         SELECT id FROM taxonomy_category WHERE kind = ?
       ))
       ORDER BY occurred_at DESC LIMIT 50`,
    )
    .bind(kind, kind)
    .all<{
      id: string;
      previous_category_id: string;
      new_category_id: string;
      actor_account_id: string | null;
      reason: string;
      status: string;
      affected_count: number;
      occurred_at: string;
      reversed_by_account_id: string | null;
      reversed_at: string | null;
      reversal_reason: string | null;
    }>();
  const aliasesByCategory = new Map<
    string,
    Array<{ id: string; value: string; matchMode: string }>
  >();
  for (const alias of aliases.results) {
    const values = aliasesByCategory.get(alias.category_id) ?? [];
    values.push({ id: alias.id, value: alias.normalized_value, matchMode: alias.match_mode });
    aliasesByCategory.set(alias.category_id, values);
  }
  return Response.json({
    categories: categoryResult.results.map((row) => ({
      id: row.id,
      kind: row.kind,
      parentId: row.parent_id,
      code: row.code,
      label: row.label,
      active: row.active === 1,
      aliases: aliasesByCategory.get(row.id) ?? [],
    })),
    parentCategories: parentCategories.results,
    proposals: proposalResult.results.map((row) => ({
      id: row.id,
      kind: row.kind,
      rawValue: row.raw_value,
      normalizedValue: row.normalized_value,
      status: row.status,
      mappedCategoryId: row.mapped_category_id,
      submittedAt: row.submitted_at,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note,
    })),
    reclassifications: operations.results.map((row) => ({
      id: row.id,
      previousCategoryId: row.previous_category_id,
      newCategoryId: row.new_category_id,
      actorAccountId: row.actor_account_id,
      reason: row.reason,
      status: row.status,
      affectedCount: row.affected_count,
      occurredAt: row.occurred_at,
      reversedByAccountId: row.reversed_by_account_id,
      reversedAt: row.reversed_at,
      reversalReason: row.reversal_reason,
    })),
  });
}

async function decideProposal(
  request: Request,
  db: D1Database,
  proposalId: string,
  actorId: string,
  occurredAt: Date,
  createId: () => string,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  if (!isObject(body) || typeof body.action !== "string" || typeof body.reason !== "string") {
    return invalid("decision");
  }
  const reason = body.reason.trim();
  if (!reason) return invalid("reason");
  const proposal = await db
    .prepare("SELECT id, kind, normalized_value, status FROM taxonomy_proposal WHERE id = ?")
    .bind(proposalId)
    .first<{ id: string; kind: TaxonomyKind; normalized_value: string; status: string }>();
  if (!proposal) return notFound();
  if (proposal.status !== "pending") return conflict("proposal_already_reviewed");

  const eventId = createId();
  const reviewedAt = occurredAt.toISOString();
  let status: string;
  let mappedCategoryId: string | null = null;
  const statements: D1PreparedStatement[] = [];

  if (body.action === "map") {
    if (typeof body.categoryId !== "string") return invalid("categoryId");
    const category = await findCategory(db, body.categoryId);
    if (!category || category.kind !== proposal.kind || category.active !== 1) {
      return invalid("categoryId");
    }
    status = "mapped";
    mappedCategoryId = category.id;
    statements.push(
      aliasInsert(db, `${eventId}_alias`, category.id, proposal.kind, proposal.normalized_value),
    );
  } else if (body.action === "create") {
    if (
      !isObject(body.category) ||
      typeof body.category.code !== "string" ||
      typeof body.category.label !== "string" ||
      !body.category.code.trim() ||
      !body.category.label.trim()
    ) {
      return invalid("category");
    }
    let parentId: string | null = null;
    if (proposal.kind === "occupation") {
      if (typeof body.category.parentId !== "string") return invalid("parentId");
      const parent = await findCategory(db, body.category.parentId);
      if (!parent || parent.kind !== "domain" || parent.active !== 1) return invalid("parentId");
      parentId = parent.id;
    }
    const categoryId = `${eventId}_category`;
    status = "created";
    mappedCategoryId = categoryId;
    statements.push(
      db
        .prepare(
          `INSERT INTO taxonomy_category (
             id, kind, parent_id, code, label, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          categoryId,
          proposal.kind,
          parentId,
          body.category.code.trim(),
          body.category.label.trim(),
          reviewedAt,
          reviewedAt,
        ),
      aliasInsert(db, `${eventId}_alias`, categoryId, proposal.kind, proposal.normalized_value),
    );
  } else if (body.action === "non_statistical") {
    status = "non_statistical";
  } else if (body.action === "dismiss") {
    status = "dismissed";
  } else {
    return invalid("action");
  }

  statements.push(
    db
      .prepare(
        `UPDATE taxonomy_proposal
         SET status = ?, mapped_category_id = ?, reviewed_by_account_id = ?, reviewed_at = ?,
             review_note = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(status, mappedCategoryId, actorId, reviewedAt, reason, proposalId),
    db
      .prepare(
        `INSERT INTO taxonomy_change_log (
           id, proposal_id, actor_account_id, entity_type, entity_id,
           previous_category_id, new_category_id, reason, occurred_at
         ) VALUES (?, ?, ?, 'proposal', ?, NULL, ?, ?, ?)`,
      )
      .bind(eventId, proposalId, actorId, proposalId, mappedCategoryId, reason, reviewedAt),
  );
  await db.batch(statements);
  return Response.json({ proposal: { id: proposalId, status, mappedCategoryId } });
}

async function updateCategory(
  request: Request,
  db: D1Database,
  categoryId: string,
  actorId: string,
  occurredAt: Date,
  createId: () => string,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  if (!isObject(body) || typeof body.reason !== "string" || !body.reason.trim()) {
    return invalid("reason");
  }
  const category = await findCategory(db, categoryId);
  if (!category) return notFound();
  const label = body.label === undefined ? category.label : body.label;
  const active = body.active === undefined ? category.active === 1 : body.active;
  if (typeof label !== "string" || !label.trim() || typeof active !== "boolean") {
    return invalid("category");
  }
  if (body.aliases !== undefined && !Array.isArray(body.aliases)) return invalid("aliases");
  const eventId = createId();
  const timestamp = occurredAt.toISOString();
  const statements: D1PreparedStatement[] = [
    db
      .prepare("UPDATE taxonomy_category SET label = ?, active = ?, updated_at = ? WHERE id = ?")
      .bind(label.trim(), active ? 1 : 0, timestamp, categoryId),
  ];
  for (const [index, alias] of (body.aliases ?? []).entries()) {
    if (
      !isObject(alias) ||
      typeof alias.value !== "string" ||
      !alias.value.trim() ||
      (alias.matchMode !== "exact" && alias.matchMode !== "suggestion")
    ) {
      return invalid("aliases");
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO taxonomy_alias (
             id, category_id, kind, normalized_value, match_mode, created_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(kind, normalized_value) DO UPDATE SET
             category_id = excluded.category_id, match_mode = excluded.match_mode`,
        )
        .bind(
          `${eventId}_alias_${index}`,
          categoryId,
          category.kind,
          normalize(alias.value),
          alias.matchMode,
          timestamp,
        ),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO admin_audit_log (
           id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
         ) VALUES (?, ?, 'taxonomy.category_update', 'taxonomy_category', ?, ?, ?)`,
      )
      .bind(
        eventId,
        actorId,
        categoryId,
        JSON.stringify({ previousLabel: category.label, label: label.trim(), active }),
        timestamp,
      ),
  );
  await db.batch(statements);
  return Response.json({
    category: { id: categoryId, label: label.trim(), active, kind: category.kind },
  });
}

async function previewReclassification(request: Request, db: D1Database): Promise<Response> {
  const input = await parseReclassificationInput(request, db, false);
  if (input instanceof Response) return input;
  const preview = await buildPreview(db, input.previous, input.next);
  return Response.json({ preview });
}

async function confirmReclassification(
  request: Request,
  db: D1Database,
  actorId: string,
  occurredAt: Date,
  createId: () => string,
): Promise<Response> {
  const input = await parseReclassificationInput(request, db, true);
  if (input instanceof Response) return input;
  const operationId = createId();
  const timestamp = occurredAt.toISOString();
  const references = REFERENCES[input.previous.kind];
  const countExpression = references
    .map(
      (reference) =>
        `(SELECT COUNT(*) FROM ${reference.table} WHERE ${reference.field} = ${sqlLiteral(input.previous.id)})`,
    )
    .join(" + ");
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO taxonomy_reclassification (
           id, previous_category_id, new_category_id, actor_account_id, reason,
           affected_count, occurred_at
         ) VALUES (?, ?, ?, ?, ?, ${countExpression}, ?)`,
      )
      .bind(operationId, input.previous.id, input.next.id, actorId, input.reason, timestamp),
  ];
  for (const reference of references) {
    statements.push(
      db.prepare(
        `INSERT INTO taxonomy_reclassification_item (
           operation_id, entity_type, entity_id, field_name,
           previous_category_id, new_category_id
         )
         SELECT ${sqlLiteral(operationId)}, ${sqlLiteral(reference.entityType)}, id,
                ${sqlLiteral(reference.field)}, ${sqlLiteral(input.previous.id)},
                ${sqlLiteral(input.next.id)}
         FROM ${reference.table} WHERE ${reference.field} = ${sqlLiteral(input.previous.id)}`,
      ),
      db.prepare(
        `UPDATE ${reference.table} SET ${reference.field} = ${sqlLiteral(input.next.id)}
         WHERE ${reference.field} = ${sqlLiteral(input.previous.id)}`,
      ),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO taxonomy_change_log (
           id, actor_account_id, entity_type, entity_id, previous_category_id,
           new_category_id, reason, occurred_at
         ) VALUES (?, ?, 'reclassification', ?, ?, ?, ?, ?)`,
      )
      .bind(
        `${operationId}_change`,
        actorId,
        operationId,
        input.previous.id,
        input.next.id,
        input.reason,
        timestamp,
      ),
  );
  await db.batch(statements);
  const operation = await findOperation(db, operationId);
  return Response.json({ operation }, { status: 201 });
}

async function reverseReclassification(
  request: Request,
  db: D1Database,
  operationId: string,
  actorId: string,
  occurredAt: Date,
  createId: () => string,
): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  if (!isObject(body) || typeof body.reason !== "string" || !body.reason.trim()) {
    return invalid("reason");
  }
  const operation = await db
    .prepare(
      `SELECT id, previous_category_id, new_category_id, status
       FROM taxonomy_reclassification WHERE id = ?`,
    )
    .bind(operationId)
    .first<{
      id: string;
      previous_category_id: string;
      new_category_id: string;
      status: string;
    }>();
  if (!operation) return notFound();
  if (operation.status !== "applied") return conflict("reclassification_already_reversed");
  const previous = await findCategory(db, operation.previous_category_id);
  if (!previous) return conflict("category_missing");
  const timestamp = occurredAt.toISOString();
  const reversalId = createId();
  const statements: D1PreparedStatement[] = [];
  for (const reference of REFERENCES[previous.kind]) {
    statements.push(
      db.prepare(
        `UPDATE ${reference.table}
         SET ${reference.field} = ${sqlLiteral(operation.previous_category_id)}
         WHERE ${reference.field} = ${sqlLiteral(operation.new_category_id)}
           AND id IN (
             SELECT entity_id FROM taxonomy_reclassification_item
             WHERE operation_id = ${sqlLiteral(operationId)}
               AND entity_type = ${sqlLiteral(reference.entityType)}
               AND field_name = ${sqlLiteral(reference.field)}
           )`,
      ),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE taxonomy_reclassification
         SET status = 'reversed', reversed_by_account_id = ?, reversed_at = ?, reversal_reason = ?
         WHERE id = ? AND status = 'applied'`,
      )
      .bind(actorId, timestamp, body.reason.trim(), operationId),
    db
      .prepare(
        `INSERT INTO taxonomy_change_log (
           id, actor_account_id, entity_type, entity_id, previous_category_id,
           new_category_id, reason, occurred_at
         ) VALUES (?, ?, 'reclassification_reversal', ?, ?, ?, ?, ?)`,
      )
      .bind(
        reversalId,
        actorId,
        operationId,
        operation.new_category_id,
        operation.previous_category_id,
        body.reason.trim(),
        timestamp,
      ),
  );
  await db.batch(statements);
  return Response.json({ operation: await findOperation(db, operationId) });
}

async function parseReclassificationInput(
  request: Request,
  db: D1Database,
  requireReason: boolean,
): Promise<{ previous: CategoryRow; next: CategoryRow; reason: string } | Response> {
  const body: unknown = await request.json().catch(() => null);
  if (
    !isObject(body) ||
    typeof body.previousCategoryId !== "string" ||
    typeof body.newCategoryId !== "string" ||
    body.previousCategoryId === body.newCategoryId
  ) {
    return invalid("categories");
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (requireReason && !reason) return invalid("reason");
  const [previous, next] = await Promise.all([
    findCategory(db, body.previousCategoryId),
    findCategory(db, body.newCategoryId),
  ]);
  if (!previous || !next) return notFound();
  if (previous.kind !== next.kind) return invalid("categories");
  if (next.active !== 1) return conflict("target_category_archived");
  return { previous, next, reason };
}

async function buildPreview(db: D1Database, previous: CategoryRow, next: CategoryRow) {
  let affectedCount = 0;
  const examples: Array<{ source: string; value: string }> = [];
  for (const reference of REFERENCES[previous.kind]) {
    const count = await db
      .prepare(`SELECT COUNT(*) AS count FROM ${reference.table} WHERE ${reference.field} = ?`)
      .bind(previous.id)
      .first<{ count: number }>();
    affectedCount += count?.count ?? 0;
    if (examples.length < 5) {
      const rows = await db
        .prepare(
          `SELECT DISTINCT ${reference.example(previous.label)} AS value
           FROM ${reference.table} WHERE ${reference.field} = ? LIMIT ?`,
        )
        .bind(previous.id, 5 - examples.length)
        .all<{ value: string }>();
      examples.push(
        ...rows.results.map((row) => ({ source: reference.entityType, value: row.value })),
      );
    }
  }
  return {
    previousCategory: { id: previous.id, label: previous.label },
    newCategory: { id: next.id, label: next.label },
    affectedCount,
    examples,
  };
}

async function findCategory(db: D1Database, id: string): Promise<CategoryRow | null> {
  return db
    .prepare("SELECT id, kind, parent_id, code, label, active FROM taxonomy_category WHERE id = ?")
    .bind(id)
    .first<CategoryRow>();
}

async function findOperation(db: D1Database, id: string) {
  const row = await db
    .prepare(
      `SELECT id, previous_category_id, new_category_id, status, affected_count,
              reason, occurred_at, reversed_at, reversal_reason
       FROM taxonomy_reclassification WHERE id = ?`,
    )
    .bind(id)
    .first<{
      id: string;
      previous_category_id: string;
      new_category_id: string;
      status: string;
      affected_count: number;
      reason: string;
      occurred_at: string;
      reversed_at: string | null;
      reversal_reason: string | null;
    }>();
  return (
    row && {
      id: row.id,
      previousCategoryId: row.previous_category_id,
      newCategoryId: row.new_category_id,
      status: row.status,
      affectedCount: row.affected_count,
      reason: row.reason,
      occurredAt: row.occurred_at,
      reversedAt: row.reversed_at,
      reversalReason: row.reversal_reason,
    }
  );
}

function aliasInsert(
  db: D1Database,
  id: string,
  categoryId: string,
  kind: TaxonomyKind,
  normalizedValue: string,
) {
  return db
    .prepare(
      `INSERT INTO taxonomy_alias (
         id, category_id, kind, normalized_value, match_mode, created_at
       ) VALUES (?, ?, ?, ?, 'exact', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(kind, normalized_value) DO UPDATE SET
         category_id = excluded.category_id, match_mode = 'exact'`,
    )
    .bind(id, categoryId, kind, normalizedValue);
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

function pathMatch(pathname: string, pattern: RegExp): string | null {
  const value = pathname.match(pattern)?.[1];
  return value ? decodeURIComponent(value) : null;
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .trim()
    .toLocaleLowerCase("fr")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function isTaxonomyKind(value: string): value is TaxonomyKind {
  return value === "domain" || value === "occupation" || value === "sector" || value === "benefit";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function unauthorized() {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}

function forbidden() {
  return Response.json({ error: { code: "admin_required" } }, { status: 403 });
}

function reauthenticationRequired() {
  return Response.json({ error: { code: "reauthentication_required" } }, { status: 428 });
}

function invalid(field: string) {
  return Response.json({ error: { code: "invalid_taxonomy_admin", field } }, { status: 422 });
}

function notFound() {
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

function conflict(code: string) {
  return Response.json({ error: { code } }, { status: 409 });
}
