import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { isRecentAuthentication } from "@/features/auth/server/reauthentication-http";
import { hashOpaqueToken } from "@/lib/security/opaque-token";
import type { IdentityProvider } from "@/lib/services/external-services";

interface DeletionDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createRequestId?: () => string;
  createAnonymousId?: () => string;
  createAuditId?: () => string;
  identity?: Pick<IdentityProvider, "deleteAccount">;
}

interface DeletionRequestRow {
  id: string;
  account_id: string | null;
  requested_at: string;
  due_at: string;
  status: string;
  processed_at: string | null;
  anonymized_contribution_count: number;
  deleted_contribution_count: number;
  note: string | null;
}

interface CandidateRow {
  activity_id: string;
  occupation_category_id: string;
  domain_category_id: string | null;
  graduation_year: number | null;
  observed_on: string | null;
  sector_category_id: string | null;
  employment_country_code: string | null;
  organization_headcount_band: string | null;
  fixed_compensation_eur_minor: number | null;
  total_compensation_fte_eur_minor: number | null;
  work_ratio_basis_points: number | null;
}

export function createDeletionHandler(dependencies: DeletionDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createRequestId = dependencies.createRequestId ?? (() => `deletion_${crypto.randomUUID()}`);

  return async function handleDeletion(request: Request): Promise<Response> {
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
    const pathname = new URL(request.url).pathname;

    if (request.method === "GET" && pathname === "/api/deletion-request") {
      const row = await findCurrentRequest(dependencies.db, session.accountId);
      return Response.json({ request: row ? presentRequest(row) : null });
    }
    if (request.method === "GET" && pathname === "/api/admin/deletion-requests") {
      if (session.role !== "admin") return forbidden();
      if (!isRecentAuthentication(session.authenticatedAt, now())) return reauthRequired();
      const result = await dependencies.db
        .prepare(
          `SELECT id, account_id, requested_at, due_at, status, processed_at,
                  anonymized_contribution_count, deleted_contribution_count, note
           FROM deletion_request ORDER BY due_at, requested_at`,
        )
        .all<DeletionRequestRow>();
      return Response.json({ requests: result.results.map(presentRequest) });
    }

    if (!(await validCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }
    if (!isRecentAuthentication(session.authenticatedAt, now())) return reauthRequired();

    if (request.method === "POST" && pathname === "/api/deletion-request") {
      const existing = await findCurrentRequest(dependencies.db, session.accountId);
      if (existing) return Response.json({ request: presentRequest(existing) });
      const requestedAt = now();
      const dueAt = addOneMonth(requestedAt);
      const id = createRequestId();
      await dependencies.db.batch([
        dependencies.db
          .prepare(
            `INSERT INTO deletion_request (id, account_id, requested_at, due_at, status)
             VALUES (?, ?, ?, ?, 'pending')`,
          )
          .bind(id, session.accountId, requestedAt.toISOString(), dueAt.toISOString()),
        dependencies.db
          .prepare(
            `UPDATE account SET status = 'deletion_pending', deletion_requested_at = ?, updated_at = ?
             WHERE id = ? AND status = 'active'`,
          )
          .bind(requestedAt.toISOString(), requestedAt.toISOString(), session.accountId),
      ]);
      const created = await findCurrentRequest(dependencies.db, session.accountId);
      return Response.json({ request: created && presentRequest(created) }, { status: 201 });
    }

    if (request.method === "DELETE" && pathname === "/api/deletion-request") {
      const current = await findCurrentRequest(dependencies.db, session.accountId);
      if (!current) return notFound();
      if (current.status !== "pending") return conflict("deletion_already_started");
      const timestamp = now().toISOString();
      await dependencies.db.batch([
        dependencies.db
          .prepare(
            "UPDATE deletion_request SET status = 'cancelled', processed_at = ? WHERE id = ?",
          )
          .bind(timestamp, current.id),
        dependencies.db
          .prepare(
            `UPDATE account SET status = 'active', deletion_requested_at = NULL, updated_at = ?
             WHERE id = ? AND status = 'deletion_pending'`,
          )
          .bind(timestamp, session.accountId),
      ]);
      const cancelled = await dependencies.db
        .prepare(
          `SELECT id, account_id, requested_at, due_at, status, processed_at,
                  anonymized_contribution_count, deleted_contribution_count, note
           FROM deletion_request WHERE id = ?`,
        )
        .bind(current.id)
        .first<DeletionRequestRow>();
      return Response.json({ request: cancelled && presentRequest(cancelled) });
    }

    const processId = pathMatch(pathname, /^\/api\/admin\/deletion-requests\/([^/]+)\/process$/);
    if (request.method === "POST" && processId) {
      if (session.role !== "admin") return forbidden();
      const report = await processDeletionRequest({
        db: dependencies.db,
        requestId: processId,
        processedByAccountId: session.accountId,
        now: now(),
        createAnonymousId:
          dependencies.createAnonymousId ?? (() => `anonymous_${crypto.randomUUID()}`),
        createAuditId: dependencies.createAuditId ?? (() => `audit_${crypto.randomUUID()}`),
        identity: dependencies.identity,
      });
      return Response.json({ report });
    }
    return new Response(null, { status: 405 });
  };
}

export async function processDeletionRequest(input: {
  db: D1Database;
  requestId: string;
  processedByAccountId: string | null;
  now: Date;
  createAnonymousId: () => string;
  createAuditId: () => string;
  identity?: Pick<IdentityProvider, "deleteAccount">;
}) {
  const request = await input.db
    .prepare(
      `SELECT request.id, request.account_id, request.status, account.firebase_uid
       FROM deletion_request AS request
       LEFT JOIN account ON account.id = request.account_id
       WHERE request.id = ?`,
    )
    .bind(input.requestId)
    .first<{
      id: string;
      account_id: string | null;
      status: string;
      firebase_uid: string | null;
    }>();
  if (!request?.account_id) throw new Error("deletion_request_not_found");
  if (request.status !== "pending") throw new Error("deletion_request_not_pending");
  const timestamp = input.now.toISOString();
  await input.db
    .prepare(
      `UPDATE deletion_request SET status = 'processing', processed_by_account_id = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(input.processedByAccountId, request.id)
    .run();

  try {
    if (request.firebase_uid && input.identity?.deleteAccount) {
      await input.identity.deleteAccount(request.firebase_uid);
    }
    const candidates = await input.db
      .prepare(
        `SELECT activity.id AS activity_id,
                activity.occupation_category_id,
                occupation.parent_id AS domain_category_id,
                profile.graduation_year,
                snapshot.observed_on,
                snapshot.sector_category_id,
                snapshot.employment_country_code,
                snapshot.organization_headcount_band,
                snapshot.fixed_compensation_eur_minor,
                snapshot.total_compensation_fte_eur_minor,
                snapshot.work_ratio_basis_points
         FROM professional_activity AS activity
         LEFT JOIN alumni_profile AS profile ON profile.account_id = activity.account_id
         LEFT JOIN taxonomy_category AS occupation ON occupation.id = activity.occupation_category_id
         LEFT JOIN situation_snapshot AS snapshot ON snapshot.id = (
           SELECT candidate.id FROM situation_snapshot AS candidate
           WHERE candidate.activity_id = activity.id
           ORDER BY candidate.observed_on DESC, candidate.recorded_at DESC LIMIT 1
         )
         WHERE activity.account_id = ?`,
      )
      .bind(request.account_id)
      .all<CandidateRow>();
    const anonymous = candidates.results.flatMap((candidate) => {
      const generalized = generalize(candidate);
      return generalized ? [{ id: input.createAnonymousId(), ...generalized }] : [];
    });
    const anonymizedCount = anonymous.length;
    const deletedCount = candidates.results.length - anonymizedCount;
    const statements: D1PreparedStatement[] = [];
    for (const contribution of anonymous) {
      statements.push(
        input.db
          .prepare(
            `INSERT INTO anonymous_contribution (
               id, source_kind, observation_month, graduation_year_band,
               domain_category_id, occupation_category_id, sector_category_id,
               country_code, region_group, organization_headcount_band,
               fixed_compensation_band_eur, total_compensation_band_eur,
               work_ratio_band, created_at
             ) VALUES (?, 'account_deletion', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            contribution.id,
            contribution.observationMonth,
            contribution.graduationYearBand,
            contribution.domainCategoryId,
            contribution.occupationCategoryId,
            contribution.sectorCategoryId,
            contribution.regionGroup,
            contribution.organizationHeadcountBand,
            contribution.fixedCompensationBand,
            contribution.totalCompensationBand,
            contribution.workRatioBand,
            timestamp,
          ),
      );
    }
    statements.push(
      input.db.prepare("DELETE FROM account WHERE id = ?").bind(request.account_id),
      input.db
        .prepare(
          `UPDATE deletion_request
           SET status = 'completed', processed_at = ?, anonymized_contribution_count = ?,
               deleted_contribution_count = ?, note = NULL
           WHERE id = ?`,
        )
        .bind(timestamp, anonymizedCount, deletedCount, request.id),
      input.db
        .prepare(
          `INSERT INTO admin_audit_log (
             id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
           ) VALUES (?, ?, 'account.deletion_complete', 'deletion_request', ?, ?, ?)`,
        )
        .bind(
          input.createAuditId(),
          input.processedByAccountId,
          request.id,
          JSON.stringify({
            anonymizedContributionCount: anonymizedCount,
            deletedContributionCount: deletedCount,
          }),
          timestamp,
        ),
    );
    await input.db.batch(statements);
    return {
      requestId: request.id,
      status: "completed",
      anonymizedContributionCount: anonymizedCount,
      deletedContributionCount: deletedCount,
    };
  } catch (error) {
    await input.db
      .prepare(
        `UPDATE deletion_request SET status = 'failed', processed_at = ?, note = 'processing_failed'
         WHERE id = ?`,
      )
      .bind(timestamp, request.id)
      .run();
    throw error;
  }
}

function generalize(candidate: CandidateRow) {
  if (
    !candidate.domain_category_id ||
    !candidate.graduation_year ||
    !candidate.observed_on ||
    !candidate.sector_category_id ||
    !candidate.employment_country_code
  ) {
    return null;
  }
  const observed = new Date(`${candidate.observed_on}T00:00:00.000Z`);
  const regionGroup = broadRegion(candidate.employment_country_code);
  if (Number.isNaN(observed.getTime()) || !regionGroup) return null;
  const graduationStart = Math.floor(candidate.graduation_year / 5) * 5;
  return {
    observationMonth: `${candidate.observed_on.slice(0, 7)}-01`,
    graduationYearBand: `${graduationStart}-${graduationStart + 4}`,
    domainCategoryId: candidate.domain_category_id,
    occupationCategoryId: candidate.occupation_category_id,
    sectorCategoryId: candidate.sector_category_id,
    regionGroup,
    organizationHeadcountBand: candidate.organization_headcount_band,
    fixedCompensationBand: compensationBand(candidate.fixed_compensation_eur_minor),
    totalCompensationBand: compensationBand(candidate.total_compensation_fte_eur_minor),
    workRatioBand: workRatioBand(candidate.work_ratio_basis_points),
  };
}

function compensationBand(minor: number | null) {
  if (minor === null) return null;
  const euros = Math.floor(minor / 100);
  if (euros < 30_000) return "0-29999";
  if (euros < 50_000) return "30000-49999";
  if (euros < 70_000) return "50000-69999";
  if (euros < 100_000) return "70000-99999";
  return "100000+";
}

function workRatioBand(value: number | null) {
  if (value === null) return null;
  if (value >= 9_000) return "full_time";
  if (value >= 6_000) return "part_time_60_89";
  return "part_time_under_60";
}

function broadRegion(countryCode: string) {
  const code = countryCode.toUpperCase();
  if (
    [
      "FR",
      "DE",
      "ES",
      "IT",
      "BE",
      "NL",
      "CH",
      "GB",
      "IE",
      "PT",
      "AT",
      "SE",
      "NO",
      "DK",
      "FI",
      "PL",
    ].includes(code)
  )
    return "europe";
  if (["US", "CA", "MX"].includes(code)) return "north_america";
  if (["DZ", "MA", "TN", "EG", "ZA", "SN", "CI"].includes(code)) return "africa";
  if (["CN", "JP", "KR", "IN", "SG", "VN", "TH"].includes(code)) return "asia";
  if (["BR", "AR", "CL", "CO", "PE"].includes(code)) return "south_america";
  if (["AU", "NZ"].includes(code)) return "oceania";
  return null;
}

async function findCurrentRequest(db: D1Database, accountId: string) {
  return db
    .prepare(
      `SELECT id, account_id, requested_at, due_at, status, processed_at,
              anonymized_contribution_count, deleted_contribution_count, note
       FROM deletion_request
       WHERE account_id = ? AND status IN ('pending', 'processing')
       ORDER BY requested_at DESC LIMIT 1`,
    )
    .bind(accountId)
    .first<DeletionRequestRow>();
}

function presentRequest(row: DeletionRequestRow) {
  return {
    id: row.id,
    status: row.status,
    requestedAt: row.requested_at,
    dueAt: row.due_at,
    ...(row.processed_at ? { processedAt: row.processed_at } : {}),
    ...(row.anonymized_contribution_count
      ? { anonymizedContributionCount: row.anonymized_contribution_count }
      : {}),
    ...(row.deleted_contribution_count
      ? { deletedContributionCount: row.deleted_contribution_count }
      : {}),
    ...(row.note ? { note: row.note } : {}),
  };
}

function addOneMonth(value: Date) {
  const targetMonth = value.getUTCMonth() + 1;
  const targetYear = value.getUTCFullYear() + Math.floor(targetMonth / 12);
  const normalizedMonth = targetMonth % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      targetYear,
      normalizedMonth,
      Math.min(value.getUTCDate(), lastDay),
      value.getUTCHours(),
      value.getUTCMinutes(),
      value.getUTCSeconds(),
      value.getUTCMilliseconds(),
    ),
  );
}

async function validCsrf(
  request: Request,
  cookies: Map<string, string>,
  expectedHash: string | null,
  pepper: string,
) {
  const csrf = cookies.get("__Host-alumni_csrf");
  return Boolean(
    request.headers.get("origin") === new URL(request.url).origin &&
    csrf &&
    csrf === request.headers.get("x-csrf-token") &&
    expectedHash &&
    (await hashOpaqueToken(csrf, pepper)) === expectedHash,
  );
}

function pathMatch(pathname: string, pattern: RegExp) {
  const value = pathname.match(pattern)?.[1];
  return value ? decodeURIComponent(value) : null;
}

function parseCookies(header: string | null) {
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
function reauthRequired() {
  return Response.json({ error: { code: "reauthentication_required" } }, { status: 428 });
}
function notFound() {
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}
function conflict(code: string) {
  return Response.json({ error: { code } }, { status: 409 });
}
