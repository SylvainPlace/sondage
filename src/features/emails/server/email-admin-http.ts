import type { D1Database } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { isRecentAuthentication } from "@/features/auth/server/reauthentication-http";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

interface EmailAdminDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createJobId?: () => string;
}

interface EmailJobRow {
  id: string;
  type: string;
  recipient_email_normalized: string;
  status: string;
  scheduled_at: string;
  attempt_count: number;
  next_attempt_at: string | null;
  sent_at: string | null;
  last_error_code: string | null;
}

export function createEmailAdminHandler(dependencies: EmailAdminDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createJobId = dependencies.createJobId ?? (() => `email_job_${crypto.randomUUID()}`);

  return async function handleEmailAdmin(request: Request): Promise<Response> {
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
    if (session.role !== "admin")
      return Response.json({ error: { code: "forbidden" } }, { status: 403 });
    if (!isRecentAuthentication(session.authenticatedAt, now())) {
      return Response.json({ error: { code: "reauthentication_required" } }, { status: 428 });
    }

    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/api/admin/emails") {
      const [configuration, candidates, jobs] = await Promise.all([
        dependencies.db
          .prepare("SELECT * FROM email_configuration WHERE id = 1")
          .first<Record<string, unknown>>(),
        dependencies.db
          .prepare(
            `SELECT id AS account_id, email_normalized FROM account
           WHERE status = 'eligible' AND email_normalized IS NOT NULL
           ORDER BY email_normalized`,
          )
          .all<{ account_id: string; email_normalized: string }>(),
        dependencies.db
          .prepare(
            `SELECT id, type, recipient_email_normalized, status, scheduled_at,
                  attempt_count, next_attempt_at, sent_at, last_error_code
           FROM email_job WHERE type IN ('invitation', 'invitation_reminder', 'profile_reminder')
           ORDER BY scheduled_at ASC, created_at ASC LIMIT 250`,
          )
          .all<EmailJobRow>(),
      ]);
      return Response.json({
        configuration: configuration ? configurationPayload(configuration) : null,
        candidates: candidates.results.map((candidate) => ({
          accountId: candidate.account_id,
          email: candidate.email_normalized,
          status: "eligible",
        })),
        jobs: jobs.results.map(jobPayload),
      });
    }

    if (!["POST", "PUT"].includes(request.method)) return new Response(null, { status: 405 });
    if (
      !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
    ) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }
    const body: unknown = await request.json().catch(() => null);
    if (!isObject(body)) return invalidRequest();

    if (request.method === "POST" && pathname === "/api/admin/emails/invitations") {
      if (
        !Array.isArray(body.accountIds) ||
        body.accountIds.length === 0 ||
        !body.accountIds.every((id) => typeof id === "string") ||
        !isFutureIsoDate(body.scheduledAt, now()) ||
        (body.reminderAt !== undefined &&
          (!isFutureIsoDate(body.reminderAt, new Date(body.scheduledAt)) ||
            body.reminderAt === body.scheduledAt))
      ) {
        return invalidRequest();
      }
      const accountIds = [...new Set(body.accountIds)];
      let scheduled = 0;
      let unchanged = 0;
      for (const accountId of accountIds) {
        const account = await dependencies.db
          .prepare("SELECT email_normalized FROM account WHERE id = ? AND status = 'eligible'")
          .bind(accountId)
          .first<{ email_normalized: string | null }>();
        if (!account?.email_normalized) continue;
        const jobs = [
          { type: "invitation", at: body.scheduledAt, key: `invitation:${accountId}` },
          ...(typeof body.reminderAt === "string"
            ? [
                {
                  type: "invitation_reminder",
                  at: body.reminderAt,
                  key: `invitation-reminder:${accountId}`,
                },
              ]
            : []),
        ];
        for (const job of jobs) {
          const result = await dependencies.db
            .prepare(
              `INSERT OR IGNORE INTO email_job (
               id, account_id, type, recipient_email_normalized, template_data_json,
               idempotency_key, priority, status, scheduled_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 200, 'pending', ?, ?, ?)`,
            )
            .bind(
              createJobId(),
              accountId,
              job.type,
              account.email_normalized,
              JSON.stringify({ activationUrl: `${new URL(request.url).origin}/` }),
              job.key,
              job.at,
              now().toISOString(),
              now().toISOString(),
            )
            .run();
          scheduled += result.meta.changes;
          unchanged += result.meta.changes === 0 ? 1 : 0;
        }
      }
      return Response.json({ scheduled, unchanged }, { status: scheduled > 0 ? 201 : 200 });
    }

    if (request.method === "PUT" && pathname === "/api/admin/emails/configuration") {
      const integerFields = [
        "invitationDailyLimit",
        "reminderDailyLimit",
        "transactionalDailyReserve",
        "providerDailyLimit",
        "reminderAfterMonths",
        "reminderRepeatMonths",
      ] as const;
      if (
        typeof body.invitationsPaused !== "boolean" ||
        typeof body.remindersPaused !== "boolean" ||
        !integerFields.every(
          (field) => Number.isInteger(body[field]) && Number(body[field]) >= 0,
        ) ||
        Number(body.providerDailyLimit) <= 0 ||
        Number(body.reminderAfterMonths) <= 0 ||
        Number(body.reminderRepeatMonths) <= 0 ||
        Number(body.transactionalDailyReserve) > Number(body.providerDailyLimit)
      ) {
        return invalidRequest();
      }
      const updatedAt = now().toISOString();
      await dependencies.db.batch([
        dependencies.db
          .prepare(
            `UPDATE email_configuration SET invitations_paused = ?, reminders_paused = ?,
           invitation_daily_limit = ?, reminder_daily_limit = ?,
           transactional_daily_reserve = ?, provider_daily_limit = ?,
           reminder_after_months = ?, reminder_repeat_months = ?,
           updated_by_account_id = ?, updated_at = ? WHERE id = 1`,
          )
          .bind(
            body.invitationsPaused ? 1 : 0,
            body.remindersPaused ? 1 : 0,
            body.invitationDailyLimit,
            body.reminderDailyLimit,
            body.transactionalDailyReserve,
            body.providerDailyLimit,
            body.reminderAfterMonths,
            body.reminderRepeatMonths,
            session.accountId,
            updatedAt,
          ),
        dependencies.db
          .prepare(
            `INSERT INTO admin_audit_log (id, actor_account_id, action, target_type,
           target_id, metadata_json, occurred_at)
           VALUES (?, ?, 'email_configuration_updated', 'email_configuration', '1', ?, ?)`,
          )
          .bind(`audit_${crypto.randomUUID()}`, session.accountId, JSON.stringify(body), updatedAt),
      ]);
      const configuration = await dependencies.db
        .prepare("SELECT * FROM email_configuration WHERE id = 1")
        .first<Record<string, unknown>>();
      return Response.json({ configuration: configurationPayload(configuration ?? {}) });
    }

    return new Response(null, { status: 404 });
  };
}

function jobPayload(job: EmailJobRow) {
  return {
    id: job.id,
    type: job.type,
    recipientEmail: job.recipient_email_normalized,
    status: job.status,
    scheduledAt: job.scheduled_at,
    attemptCount: job.attempt_count,
    nextAttemptAt: job.next_attempt_at,
    sentAt: job.sent_at,
    lastErrorCode: job.last_error_code,
  };
}

function configurationPayload(row: Record<string, unknown>) {
  return {
    remindersPaused: row.reminders_paused === 1,
    invitationsPaused: row.invitations_paused === 1,
    reminderAfterMonths: row.reminder_after_months,
    reminderRepeatMonths: row.reminder_repeat_months,
    reminderDailyLimit: row.reminder_daily_limit,
    invitationDailyLimit: row.invitation_daily_limit,
    transactionalDailyReserve: row.transactional_daily_reserve,
    providerDailyLimit: row.provider_daily_limit,
  };
}

function isFutureIsoDate(value: unknown, after: Date): value is string {
  return (
    typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value) >= after
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
    if (separator >= 0)
      cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

function invalidRequest(): Response {
  return Response.json({ error: { code: "invalid_email_automation_request" } }, { status: 422 });
}
function unauthorized(): Response {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}
