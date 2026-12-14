import { dailyCapacitySql, utcDayStart } from "./daily-capacity";
import type { D1Database } from "@cloudflare/workers-types";

import type { EmailProvider } from "@/lib/services/external-services";
import { addUtcMonthsClamped } from "@/lib/security/session-time";

interface SchedulerInput {
  db: D1Database;
  email: EmailProvider;
  now?: Date;
  batchSize?: number;
  createLogId?: (jobId: string, attempt: number) => string;
  appBaseUrl?: string;
}

interface EmailConfigurationRow {
  reminders_paused: number;
  invitations_paused: number;
  reminder_daily_limit: number;
  invitation_daily_limit: number;
  transactional_daily_reserve: number;
  provider_daily_limit: number;
  reminder_after_months: number;
  reminder_repeat_months: number;
}

interface EmailJobRow {
  id: string;
  type:
    | "activation_code"
    | "password_reset"
    | "email_change"
    | "invitation"
    | "invitation_reminder"
    | "profile_reminder";
  recipient_email_normalized: string;
  template_data_json: string;
  idempotency_key: string;
  attempt_count: number;
}

export interface EmailSchedulerReport {
  materialized: number;
  reserved: number;
  sent: number;
  retried: number;
  failed: number;
}

export async function runEmailScheduler(input: SchedulerInput): Promise<EmailSchedulerReport> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const startOfDay = utcDayStart(now);
  const configuration = await input.db
    .prepare(
      `SELECT reminders_paused, invitations_paused, reminder_daily_limit,
              invitation_daily_limit, transactional_daily_reserve, provider_daily_limit,
              reminder_after_months, reminder_repeat_months
       FROM email_configuration WHERE id = 1`,
    )
    .first<EmailConfigurationRow>();
  if (!configuration) throw new Error("Email configuration is missing");

  await cancelStaleCampaignJobs(input.db, nowIso);

  const materialized = await materializeProfileReminders(
    input.db,
    configuration,
    now,
    input.appBaseUrl ?? "",
  );
  const sentToday = await sentCounts(input.db, startOfDay);
  const providerCapacity = Math.max(
    0,
    configuration.provider_daily_limit -
      configuration.transactional_daily_reserve -
      sentToday.total,
  );
  const invitationCapacity = configuration.invitations_paused
    ? 0
    : Math.max(0, configuration.invitation_daily_limit - sentToday.invitations);
  const reminderCapacity = configuration.reminders_paused
    ? 0
    : Math.max(0, configuration.reminder_daily_limit - sentToday.reminders);
  const candidates = await input.db
    .prepare(
      `SELECT job.id, job.type, job.recipient_email_normalized, job.template_data_json,
              job.idempotency_key, job.attempt_count
       FROM email_job AS job
       LEFT JOIN account ON account.id = job.account_id
       WHERE job.status IN ('pending', 'retry') AND job.scheduled_at <= ?
         AND (job.next_attempt_at IS NULL OR job.next_attempt_at <= ?)
         AND (
           (job.type IN ('invitation', 'invitation_reminder') AND account.status = 'eligible') OR
           (job.type = 'profile_reminder' AND account.status = 'active') OR
           job.type IN ('activation_code', 'password_reset', 'email_change')
         )
       ORDER BY job.priority ASC, job.scheduled_at ASC, job.created_at ASC
       LIMIT ?`,
    )
    .bind(nowIso, nowIso, Math.max(input.batchSize ?? 20, 1) * 4)
    .all<EmailJobRow>();

  let invitations = 0;
  let reminders = 0;
  const reserved: EmailJobRow[] = [];
  for (const job of candidates.results) {
    if (reserved.length >= Math.min(input.batchSize ?? 20, providerCapacity)) break;
    if (isInvitation(job.type)) {
      if (invitations >= invitationCapacity) continue;
      invitations += 1;
    } else if (job.type === "profile_reminder") {
      if (reminders >= reminderCapacity) continue;
      reminders += 1;
    }
    const reservation = await input.db
      .prepare(
        `UPDATE email_job SET status = 'sending', reserved_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('pending', 'retry') AND ${dailyCapacitySql}`,
      )
      .bind(nowIso, nowIso, job.id, startOfDay, startOfDay)
      .run();
    if (reservation.meta.changes === 1) reserved.push(job);
  }

  const report: EmailSchedulerReport = {
    materialized,
    reserved: reserved.length,
    sent: 0,
    retried: 0,
    failed: 0,
  };
  for (const job of reserved) {
    const attempt = job.attempt_count + 1;
    try {
      const result = await input.email.send({
        to: job.recipient_email_normalized,
        template: templateName(job.type),
        variables: parseTemplateData(job.template_data_json),
        idempotencyKey: job.idempotency_key,
      });
      await input.db.batch([
        input.db
          .prepare(
            `UPDATE email_job SET status = 'sent', sent_at = ?, attempt_count = ?,
             reserved_at = NULL, last_error_code = NULL, updated_at = ? WHERE id = ?`,
          )
          .bind(nowIso, attempt, nowIso, job.id),
        input.db
          .prepare(
            `INSERT INTO email_delivery_log (id, email_job_id, provider_message_id,
             attempt_number, outcome, provider_status, occurred_at)
             VALUES (?, ?, ?, ?, 'sent', 'accepted', ?)`,
          )
          .bind(createLogId(input, job.id, attempt), job.id, result.messageId, attempt, nowIso),
      ]);
      report.sent += 1;
    } catch (error: unknown) {
      const transient = isTransientEmailError(error);
      const retry = transient && attempt < 5;
      const errorCode = emailErrorCode(error);
      await input.db.batch([
        input.db
          .prepare(
            `UPDATE email_job SET status = ?, attempt_count = ?, reserved_at = NULL,
             next_attempt_at = ?, last_error_code = ?, updated_at = ? WHERE id = ?`,
          )
          .bind(
            retry ? "retry" : "failed",
            attempt,
            retry ? nextAttemptAt(now, attempt) : null,
            errorCode,
            nowIso,
            job.id,
          ),
        input.db
          .prepare(
            `INSERT INTO email_delivery_log (id, email_job_id, attempt_number, outcome,
             error_code, occurred_at) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            createLogId(input, job.id, attempt),
            job.id,
            attempt,
            retry ? "temporary_failure" : "permanent_failure",
            errorCode,
            nowIso,
          ),
      ]);
      if (retry) report.retried += 1;
      else report.failed += 1;
    }
  }
  return report;
}

async function cancelStaleCampaignJobs(db: D1Database, nowIso: string): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE email_job SET status = 'cancelled', reserved_at = NULL, updated_at = ?
       WHERE status IN ('pending', 'retry') AND type IN ('invitation', 'invitation_reminder')
         AND account_id IN (SELECT id FROM account WHERE status != 'eligible')`,
      )
      .bind(nowIso),
    db
      .prepare(
        `UPDATE email_job SET status = 'cancelled', reserved_at = NULL, updated_at = ?
       WHERE status IN ('pending', 'retry') AND type = 'profile_reminder'
         AND account_id IN (
           SELECT account.id FROM account
           LEFT JOIN alumni_profile AS profile ON profile.account_id = account.id
           WHERE account.status != 'active' OR COALESCE(profile.reminders_enabled, 0) = 0
         )`,
      )
      .bind(nowIso),
  ]);
}

async function materializeProfileReminders(
  db: D1Database,
  configuration: EmailConfigurationRow,
  now: Date,
  appBaseUrl: string,
): Promise<number> {
  const candidates = await db
    .prepare(
      `SELECT account.id AS account_id, account.email_normalized,
              MAX(snapshot.observed_on) AS latest_snapshot_on,
              MAX(confirmation.confirmed_on) AS latest_confirmation_on,
              MAX(job.scheduled_at) AS latest_reminder_at
       FROM account
       INNER JOIN alumni_profile AS profile ON profile.account_id = account.id
       INNER JOIN professional_activity AS activity
         ON activity.account_id = account.id AND activity.is_primary = 1 AND activity.ended_on IS NULL
       INNER JOIN situation_snapshot AS snapshot ON snapshot.activity_id = activity.id
       LEFT JOIN activity_confirmation AS confirmation ON confirmation.activity_id = activity.id
       LEFT JOIN email_job AS job
         ON job.account_id = account.id AND job.type = 'profile_reminder'
            AND job.status != 'cancelled'
       WHERE account.status = 'active' AND profile.reminders_enabled = 1
         AND account.email_normalized IS NOT NULL
       GROUP BY account.id, account.email_normalized`,
    )
    .all<{
      account_id: string;
      email_normalized: string;
      latest_snapshot_on: string;
      latest_confirmation_on: string | null;
      latest_reminder_at: string | null;
    }>();
  let created = 0;
  for (const candidate of candidates.results) {
    const freshestOn =
      candidate.latest_confirmation_on &&
      candidate.latest_confirmation_on > candidate.latest_snapshot_on
        ? candidate.latest_confirmation_on
        : candidate.latest_snapshot_on;
    const anchor = candidate.latest_reminder_at
      ? new Date(candidate.latest_reminder_at)
      : new Date(`${freshestOn}T00:00:00.000Z`);
    const delayMonths = candidate.latest_reminder_at
      ? configuration.reminder_repeat_months
      : configuration.reminder_after_months;
    const dueAt = addUtcMonthsClamped(anchor, delayMonths);
    if (dueAt > now) continue;
    const dueDate = dueAt.toISOString().slice(0, 10);
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO email_job (
           id, account_id, type, recipient_email_normalized, template_data_json,
           idempotency_key, priority, status, scheduled_at, created_at, updated_at
         ) VALUES (?, ?, 'profile_reminder', ?, ?, ?, 300, 'pending', ?, ?, ?)`,
      )
      .bind(
        `email_job_${crypto.randomUUID()}`,
        candidate.account_id,
        candidate.email_normalized,
        JSON.stringify({ dashboardUrl: `${appBaseUrl.replace(/\/$/, "")}/` }),
        `profile-reminder:${candidate.account_id}:${dueDate}`,
        dueAt.toISOString(),
        now.toISOString(),
        now.toISOString(),
      )
      .run();
    created += result.meta.changes;
  }
  return created;
}

async function sentCounts(db: D1Database, startOfDay: string) {
  const result = await db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN type IN ('invitation', 'invitation_reminder') THEN 1 ELSE 0 END) AS invitations,
         SUM(CASE WHEN type = 'profile_reminder' THEN 1 ELSE 0 END) AS reminders
       FROM email_job WHERE status = 'sent' AND sent_at >= ?`,
    )
    .bind(startOfDay)
    .first<{ total: number; invitations: number | null; reminders: number | null }>();
  return {
    total: result?.total ?? 0,
    invitations: result?.invitations ?? 0,
    reminders: result?.reminders ?? 0,
  };
}

function isInvitation(type: EmailJobRow["type"]): boolean {
  return type === "invitation" || type === "invitation_reminder";
}

function templateName(type: EmailJobRow["type"]): string {
  if (type === "invitation") return "alumni-invitation";
  if (type === "invitation_reminder") return "alumni-invitation-reminder";
  if (type === "profile_reminder") return "profile-reminder";
  if (type === "password_reset") return "password-reset-code";
  if (type === "email_change") return "email-change-code";
  return "activation-code";
}

function parseTemplateData(value: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function isTransientEmailError(error: unknown): boolean {
  return error instanceof Error && /429|5\d\d|timeout|temporar|rate.?limit/i.test(error.message);
}

function emailErrorCode(error: unknown): string {
  if (error instanceof Error) {
    const status = error.message.match(/\b(\d{3})\b/)?.[1];
    return status ? `provider_${status}` : "provider_error";
  }
  return "unknown_error";
}

function nextAttemptAt(now: Date, attempt: number): string {
  const delayHours = Math.min(2 ** Math.max(0, attempt - 1), 24);
  return new Date(now.getTime() + delayHours * 60 * 60 * 1000).toISOString();
}

function createLogId(input: SchedulerInput, jobId: string, attempt: number): string {
  return input.createLogId?.(jobId, attempt) ?? `email_log_${crypto.randomUUID()}`;
}
