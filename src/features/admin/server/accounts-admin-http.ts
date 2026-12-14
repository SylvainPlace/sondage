import { dailyCapacitySql, utcDayStart } from "@/features/emails/server/daily-capacity";
import type { D1Database } from "@cloudflare/workers-types";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { normalizeEmail } from "@/features/accounts/server/account";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { hashOpaqueToken } from "@/lib/security/opaque-token";
import type { EmailProvider, IdentityProvider } from "@/lib/services/external-services";

interface AccountsAdminDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createAccountId?: (emailNormalized: string) => string;
  createAuditId?: () => string;
  verificationPepper?: string;
  email?: EmailProvider;
  identity?: Pick<IdentityProvider, "updateEmail">;
  createChallengeId?: () => string;
  createCode?: () => string;
}

interface AccountAccessRow {
  id: string;
  email_normalized: string | null;
  role: "alumni" | "admin";
  status: "eligible" | "active" | "suspended" | "deletion_pending" | "deleted";
  activated_at: string | null;
  suspended_at: string | null;
  deletion_requested_at: string | null;
  created_at: string;
  updated_at: string;
}

export function createAccountsAdminHandler(dependencies: AccountsAdminDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createAccountId = dependencies.createAccountId ?? (() => `account_${crypto.randomUUID()}`);
  const createAuditId = dependencies.createAuditId ?? (() => `audit_${crypto.randomUUID()}`);
  const createChallengeId =
    dependencies.createChallengeId ?? (() => `email_change_${crypto.randomUUID()}`);
  const createCode = dependencies.createCode ?? createSixDigitCode;

  return async function handleAccountsAdmin(request: Request): Promise<Response> {
    const token = parseCookies(request.headers.get("cookie")).get("__Host-alumni_session");
    if (!token) return unauthorized();
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return unauthorized();
    if (session.role !== "admin") return forbidden();

    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/api/admin/accounts") {
      const result = await dependencies.db
        .prepare(
          `SELECT id, email_normalized, role, status, activated_at, suspended_at,
                  deletion_requested_at, created_at, updated_at
           FROM account
           WHERE status != 'deleted'
           ORDER BY email_normalized, id`,
        )
        .all<AccountAccessRow>();
      return Response.json({
        accounts: result.results.map((account) => ({
          id: account.id,
          email: account.email_normalized,
          role: account.role,
          status: account.status,
          activatedAt: account.activated_at,
          suspendedAt: account.suspended_at,
          deletionRequestedAt: account.deletion_requested_at,
          createdAt: account.created_at,
          updatedAt: account.updated_at,
        })),
      });
    }

    if (request.method === "POST" && pathname === "/api/admin/accounts/import") {
      const cookies = parseCookies(request.headers.get("cookie"));
      if (
        !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
      ) {
        return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ error: { code: "invalid_json" } }, { status: 400 });
      }
      if (!isJsonObject(body) || !Array.isArray(body.emails)) {
        return Response.json({ error: { code: "invalid_whitelist" } }, { status: 422 });
      }

      const uniqueEmails = new Set<string>();
      const anomalies: Array<{ index: number; reason: string }> = [];
      let duplicates = 0;
      for (const [index, candidate] of body.emails.entries()) {
        if (typeof candidate !== "string") {
          anomalies.push({ index, reason: "not_a_string" });
          continue;
        }
        const email = normalizeEmail(candidate);
        if (!isEmail(email)) {
          anomalies.push({ index, reason: "invalid_email" });
          continue;
        }
        if (uniqueEmails.has(email)) {
          duplicates += 1;
          continue;
        }
        uniqueEmails.add(email);
      }

      const repository = new AccountRepository(dependencies.db);
      let created = 0;
      const occurredAt = now().toISOString();
      for (const email of uniqueEmails) {
        const result = await repository.ensureEligible({
          id: createAccountId(email),
          email,
          now: occurredAt,
        });
        if (result.created) created += 1;
      }
      const report = {
        received: body.emails.length,
        unique: uniqueEmails.size,
        created,
        unchanged: uniqueEmails.size - created,
        invalid: anomalies.length,
        duplicates,
        anomalies,
      };
      await dependencies.db
        .prepare(
          `INSERT INTO admin_audit_log (
             id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
           ) VALUES (?, ?, 'account.whitelist_import', 'account_collection', NULL, ?, ?)`,
        )
        .bind(createAuditId(), session.accountId, JSON.stringify(report), occurredAt)
        .run();
      return Response.json(report);
    }

    const emailChangeAccountId = emailChangeAccountIdFromPath(pathname);
    if ((request.method === "POST" || request.method === "PUT") && emailChangeAccountId) {
      const cookies = parseCookies(request.headers.get("cookie"));
      if (
        !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
      ) {
        return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
      }
      if (!dependencies.verificationPepper || !dependencies.email || !dependencies.identity) {
        return Response.json({ error: { code: "email_change_unavailable" } }, { status: 503 });
      }
      const body: unknown = await request.json().catch(() => null);
      if (!isJsonObject(body) || typeof body.email !== "string") {
        return Response.json({ error: { code: "invalid_email_change" } }, { status: 422 });
      }
      const emailNormalized = normalizeEmail(body.email);
      if (!isEmail(emailNormalized)) {
        return Response.json({ error: { code: "invalid_email_change" } }, { status: 422 });
      }
      const repository = new AccountRepository(dependencies.db);
      const target = await repository.findById(emailChangeAccountId);
      if (!target || target.status === "deleted" || !target.firebaseUid) {
        return Response.json({ error: { code: "not_found" } }, { status: 404 });
      }
      const existing = await repository.findByEmail(emailNormalized);
      if (existing && existing.id !== target.id) {
        await insertAudit(dependencies.db, {
          id: createAuditId(),
          actorAccountId: session.accountId,
          action: "account.email_change_rejected",
          targetId: target.id,
          metadata: { result: "rejected", reason: "email_already_used" },
          occurredAt: now().toISOString(),
        });
        return Response.json({ error: { code: "email_already_used" } }, { status: 409 });
      }

      if (request.method === "POST") {
        const requestedAt = now();
        const challengeId = createChallengeId();
        const code = createCode();
        const reservation = await dependencies.db
          .prepare(
            `INSERT INTO verification_challenge (
               id, account_id, target_email_normalized, purpose, code_hash, requested_at, expires_at
             ) SELECT ?, ?, ?, 'email_change', ?, ?, ? WHERE ${dailyCapacitySql}`,
          )
          .bind(
            challengeId,
            target.id,
            emailNormalized,
            await hashOpaqueToken(code, dependencies.verificationPepper),
            requestedAt.toISOString(),
            new Date(requestedAt.getTime() + 10 * 60 * 1000).toISOString(),
            utcDayStart(requestedAt),
            utcDayStart(requestedAt),
          )
          .run();
        if (!reservation.meta.changes)
          return Response.json(
            { error: { code: "daily_limit", message: "Plafond quotidien atteint." } },
            { status: 429 },
          );
        try {
          await dependencies.email.send({
            to: emailNormalized,
            template: "email-change-code",
            variables: { code, expiresInMinutes: "10" },
            idempotencyKey: `email-change:${challengeId}`,
          });
        } catch {
          await dependencies.db
            .prepare("UPDATE verification_challenge SET invalidated_at = ? WHERE id = ?")
            .bind(now().toISOString(), challengeId)
            .run();
          return Response.json({ error: { code: "email_unavailable" } }, { status: 503 });
        }
        await insertAudit(dependencies.db, {
          id: createAuditId(),
          actorAccountId: session.accountId,
          action: "account.email_change_request",
          targetId: target.id,
          metadata: { result: "success" },
          occurredAt: requestedAt.toISOString(),
        });
        return Response.json({ accepted: true }, { status: 202 });
      }

      if (typeof body.code !== "string") {
        return Response.json({ error: { code: "invalid_email_change" } }, { status: 422 });
      }
      const completedAt = now().toISOString();
      const challenge = await dependencies.db
        .prepare(
          `SELECT id, code_hash, attempt_count, max_attempts, expires_at, consumed_at, invalidated_at
           FROM verification_challenge
           WHERE account_id = ? AND target_email_normalized = ? AND purpose = 'email_change'
           ORDER BY requested_at DESC LIMIT 1`,
        )
        .bind(target.id, emailNormalized)
        .first<{
          id: string;
          code_hash: string;
          attempt_count: number;
          max_attempts: number;
          expires_at: string;
          consumed_at: string | null;
          invalidated_at: string | null;
        }>();
      if (
        !challenge ||
        challenge.consumed_at ||
        challenge.invalidated_at ||
        challenge.expires_at <= completedAt ||
        challenge.attempt_count >= challenge.max_attempts
      ) {
        await insertAudit(dependencies.db, {
          id: createAuditId(),
          actorAccountId: session.accountId,
          action: "account.email_change_rejected",
          targetId: target.id,
          metadata: { result: "rejected", reason: "invalid_code" },
          occurredAt: completedAt,
        });
        return Response.json({ error: { code: "invalid_code" } }, { status: 400 });
      }
      const submittedHash = await hashOpaqueToken(body.code, dependencies.verificationPepper);
      if (submittedHash !== challenge.code_hash) {
        await dependencies.db
          .prepare(
            `UPDATE verification_challenge
             SET attempt_count = attempt_count + 1,
                 invalidated_at = CASE WHEN attempt_count + 1 >= max_attempts THEN ? ELSE NULL END
             WHERE id = ?`,
          )
          .bind(completedAt, challenge.id)
          .run();
        await insertAudit(dependencies.db, {
          id: createAuditId(),
          actorAccountId: session.accountId,
          action: "account.email_change_rejected",
          targetId: target.id,
          metadata: { result: "rejected", reason: "invalid_code" },
          occurredAt: completedAt,
        });
        return Response.json({ error: { code: "invalid_code" } }, { status: 400 });
      }
      try {
        await dependencies.identity.updateEmail({
          uid: target.firebaseUid,
          emailNormalized,
        });
      } catch {
        return Response.json({ error: { code: "identity_unavailable" } }, { status: 503 });
      }
      await dependencies.db.batch([
        dependencies.db
          .prepare("UPDATE account SET email_normalized = ?, updated_at = ? WHERE id = ?")
          .bind(emailNormalized, completedAt, target.id),
        dependencies.db
          .prepare("UPDATE verification_challenge SET consumed_at = ? WHERE id = ?")
          .bind(completedAt, challenge.id),
        dependencies.db
          .prepare(
            `INSERT INTO admin_audit_log (
               id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
             ) VALUES (?, ?, 'account.email_change_complete', 'account', ?, ?, ?)`,
          )
          .bind(
            createAuditId(),
            session.accountId,
            target.id,
            JSON.stringify({ result: "success" }),
            completedAt,
          ),
      ]);
      const updated = await repository.findById(target.id);
      return Response.json({
        account: updated && {
          id: updated.id,
          email: updated.emailNormalized,
          role: updated.role,
          status: updated.status,
        },
      });
    }

    const accountId = accountIdFromPath(pathname);
    if (request.method === "PATCH" && accountId) {
      const cookies = parseCookies(request.headers.get("cookie"));
      if (
        !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
      ) {
        return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
      }
      const body: unknown = await request.json().catch(() => null);
      if (
        !isJsonObject(body) ||
        (body.status !== "suspended" && body.status !== "active") ||
        Object.keys(body).some((key) => key !== "status")
      ) {
        return Response.json({ error: { code: "invalid_account_status" } }, { status: 422 });
      }
      const repository = new AccountRepository(dependencies.db);
      const target = await repository.findById(accountId);
      if (!target || target.status === "deleted") {
        return Response.json({ error: { code: "not_found" } }, { status: 404 });
      }
      if (body.status === "active" && target.firebaseUid === null) {
        return Response.json({ error: { code: "account_not_activated" } }, { status: 409 });
      }
      const occurredAt = now().toISOString();
      const action = body.status === "suspended" ? "account.suspend" : "account.reactivate";
      const statements = [
        dependencies.db
          .prepare(
            `UPDATE account
             SET status = ?, suspended_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .bind(
            body.status,
            body.status === "suspended" ? occurredAt : null,
            occurredAt,
            accountId,
          ),
        ...(body.status === "suspended"
          ? [
              dependencies.db
                .prepare(
                  `UPDATE user_session
                   SET revoked_at = ?, revoke_reason = 'admin_suspension'
                   WHERE account_id = ? AND revoked_at IS NULL`,
                )
                .bind(occurredAt, accountId),
            ]
          : []),
        dependencies.db
          .prepare(
            `INSERT INTO admin_audit_log (
               id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
             ) VALUES (?, ?, ?, 'account', ?, ?, ?)`,
          )
          .bind(
            createAuditId(),
            session.accountId,
            action,
            accountId,
            JSON.stringify({
              result: "success",
              previousStatus: target.status,
              status: body.status,
            }),
            occurredAt,
          ),
      ];
      await dependencies.db.batch(statements);
      const updated = await repository.findById(accountId);
      return Response.json({
        account: updated && {
          id: updated.id,
          email: updated.emailNormalized,
          role: updated.role,
          status: updated.status,
          activatedAt: updated.activatedAt,
          suspendedAt: updated.suspendedAt,
          deletionRequestedAt: updated.deletionRequestedAt,
          createdAt: updated.createdAt,
          updatedAt: updated.updatedAt,
        },
      });
    }

    return new Response(null, { status: 405 });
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

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
}

function accountIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/api\/admin\/accounts\/([^/]+)$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function emailChangeAccountIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/api\/admin\/accounts\/([^/]+)\/email-change$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

async function insertAudit(
  db: D1Database,
  input: {
    id: string;
    actorAccountId: string;
    action: string;
    targetId: string;
    metadata: Record<string, unknown>;
    occurredAt: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO admin_audit_log (
         id, actor_account_id, action, target_type, target_id, metadata_json, occurred_at
       ) VALUES (?, ?, ?, 'account', ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.actorAccountId,
      input.action,
      input.targetId,
      JSON.stringify(input.metadata),
      input.occurredAt,
    )
    .run();
}

function createSixDigitCode(): string {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return String((values[0] ?? 0) % 1_000_000).padStart(6, "0");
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

function forbidden(): Response {
  return Response.json({ error: { code: "admin_required" } }, { status: 403 });
}
