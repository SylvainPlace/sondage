// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EmailProvider } from "@/lib/services/external-services";
import { AccountRepository } from "@/features/accounts/server/account-repository";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { runEmailScheduler } from "./email-scheduler";

describe("runEmailScheduler", () => {
  let database: D1TestDatabase;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    await database.db
      .prepare(
        `UPDATE email_configuration SET invitations_paused = 0, reminders_paused = 0,
       invitation_daily_limit = 2, reminder_daily_limit = 2,
       provider_daily_limit = 5, transactional_daily_reserve = 2`,
      )
      .run();
  });

  afterEach(async () => database.dispose());

  it("counts codes and pending reservations against the global daily limit", async () => {
    await database.db
      .prepare(
        "UPDATE email_configuration SET provider_daily_limit=2, transactional_daily_reserve=0",
      )
      .run();
    await database.db
      .prepare(
        "INSERT INTO verification_challenge(id,target_email_normalized,purpose,code_hash,requested_at,expires_at) VALUES('code','user@example.org','activation','hash','2026-09-22T07:00:00.000Z','2026-09-22T07:10:00.000Z')",
      )
      .run();
    await insertJob("invite_1", "invitation", "a@example.org", 200);
    await insertJob("invite_2", "invitation", "b@example.org", 200);
    const send = vi.fn(async () => ({ messageId: "ok" }));
    const input = { db: database.db, email: { send }, now: new Date("2026-09-22T08:00:00.000Z") };
    expect((await runEmailScheduler(input)).sent).toBe(1);
    expect((await runEmailScheduler(input)).sent).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps the transactional reserve while applying separate invitation and reminder caps", async () => {
    await insertJob("invite_1", "invitation", "a@example.org", 200);
    await insertJob("invite_2", "invitation", "b@example.org", 200);
    await insertJob("invite_3", "invitation", "c@example.org", 200);
    await insertJob("reminder_1", "profile_reminder", "d@example.org", 300);
    const send = vi.fn(async (message) => ({ messageId: `resend_${message.to}` }));
    const email: EmailProvider = { send };

    const report = await runEmailScheduler({
      db: database.db,
      email,
      now: new Date("2026-09-22T08:00:00.000Z"),
      createLogId: (jobId, attempt) => `log_${jobId}_${attempt}`,
    });

    expect(report).toEqual({ materialized: 0, reserved: 3, sent: 3, retried: 0, failed: 0 });
    expect(send.mock.calls.map(([message]) => message.to)).toEqual([
      "a@example.org",
      "b@example.org",
      "d@example.org",
    ]);
    const jobs = await database.db
      .prepare("SELECT id, status FROM email_job ORDER BY id")
      .all<{ id: string; status: string }>();
    expect(jobs.results).toEqual([
      { id: "invite_1", status: "sent" },
      { id: "invite_2", status: "sent" },
      { id: "invite_3", status: "pending" },
      { id: "reminder_1", status: "sent" },
    ]);
  });

  it("retries a temporary provider failure with backoff without duplicating a successful delivery", async () => {
    await insertJob("invite_retry", "invitation", "retry@example.org", 200);
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("Resend request failed (503)"))
      .mockResolvedValueOnce({ messageId: "resend_retry" });
    const input = {
      db: database.db,
      email: { send } satisfies EmailProvider,
      createLogId: (jobId: string, attempt: number) => `log_${jobId}_${attempt}`,
    };

    const first = await runEmailScheduler({ ...input, now: new Date("2026-09-22T08:00:00.000Z") });
    expect(first).toMatchObject({ reserved: 1, sent: 0, retried: 1, failed: 0 });
    const waiting = await database.db
      .prepare(
        "SELECT status, attempt_count, next_attempt_at FROM email_job WHERE id = 'invite_retry'",
      )
      .first<{ status: string; attempt_count: number; next_attempt_at: string }>();
    expect(waiting).toEqual({
      status: "retry",
      attempt_count: 1,
      next_attempt_at: "2026-09-22T09:00:00.000Z",
    });

    const tooSoon = await runEmailScheduler({
      ...input,
      now: new Date("2026-09-22T08:30:00.000Z"),
    });
    expect(tooSoon.reserved).toBe(0);
    const recovered = await runEmailScheduler({
      ...input,
      now: new Date("2026-09-22T09:00:00.000Z"),
    });
    expect(recovered).toMatchObject({ reserved: 1, sent: 1, retried: 0 });
    const duplicateRun = await runEmailScheduler({
      ...input,
      now: new Date("2026-09-22T10:00:00.000Z"),
    });
    expect(duplicateRun.reserved).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("materializes one reminder from freshness and alumni preferences, then remains idempotent", async () => {
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({
      id: "account_reminder",
      email: "freshness@example.org",
      now: "2024-01-01T08:00:00.000Z",
    });
    await accounts.activate("account_reminder", "firebase_reminder", "2024-01-01T08:01:00.000Z");
    await database.db
      .prepare(
        `INSERT INTO alumni_profile (account_id, reminders_enabled, created_at, updated_at)
       VALUES ('account_reminder', 1, ?, ?)`,
      )
      .bind("2024-01-01T08:00:00.000Z", "2024-01-01T08:00:00.000Z")
      .run();
    await database.db
      .prepare(
        `INSERT INTO professional_activity (id, account_id, occupation_category_id, started_on,
       is_primary, created_at, updated_at) VALUES
       ('activity_reminder', 'account_reminder', 'occupation_backend', '2024-01-01', 1, ?, ?)`,
      )
      .bind("2024-01-01T08:00:00.000Z", "2024-01-01T08:00:00.000Z")
      .run();
    await database.db
      .prepare(
        `INSERT INTO situation_snapshot (id, activity_id, observed_on, recorded_at, job_title,
       employment_relation, sector_category_id, employment_country_code,
       work_ratio_basis_points, source, updated_at)
       VALUES ('snapshot_reminder', 'activity_reminder', '2025-09-01', ?, 'Développeur',
       'permanent', 'sector_technology', 'FR', 10000, 'alumni', ?)`,
      )
      .bind("2025-09-01T08:00:00.000Z", "2025-09-01T08:00:00.000Z")
      .run();
    const send = vi.fn(async () => ({ messageId: "resend_reminder" }));
    const input = {
      db: database.db,
      email: { send } satisfies EmailProvider,
      now: new Date("2026-09-22T08:00:00.000Z"),
      createLogId: (jobId: string, attempt: number) => `log_${jobId}_${attempt}`,
    };

    const first = await runEmailScheduler(input);
    expect(first).toMatchObject({ materialized: 1, sent: 1 });
    const second = await runEmailScheduler(input);
    expect(second).toMatchObject({ materialized: 0, reserved: 0, sent: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("pauses and resumes due invitations without creating a duplicate", async () => {
    await insertJob("invite_paused", "invitation", "paused@example.org", 200);
    await database.db.prepare("UPDATE email_configuration SET invitations_paused = 1").run();
    const send = vi.fn(async () => ({ messageId: "resend_paused" }));
    const input = {
      db: database.db,
      email: { send } satisfies EmailProvider,
      now: new Date("2026-09-22T08:00:00.000Z"),
    };

    expect((await runEmailScheduler(input)).reserved).toBe(0);
    await database.db.prepare("UPDATE email_configuration SET invitations_paused = 0").run();
    expect(await runEmailScheduler(input)).toMatchObject({ reserved: 1, sent: 1 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  async function insertJob(
    id: string,
    type: "invitation" | "profile_reminder",
    recipient: string,
    priority: number,
  ) {
    const accountId = `account_${id}`;
    await database.db
      .prepare(
        `INSERT INTO account (id, email_normalized, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(
        accountId,
        recipient,
        type === "invitation" ? "eligible" : "active",
        "2026-09-20T07:00:00.000Z",
        "2026-09-20T07:00:00.000Z",
      )
      .run();
    if (type === "profile_reminder") {
      await database.db
        .prepare(
          `INSERT INTO alumni_profile (account_id, reminders_enabled, created_at, updated_at)
         VALUES (?, 1, ?, ?)`,
        )
        .bind(accountId, "2026-09-20T07:00:00.000Z", "2026-09-20T07:00:00.000Z")
        .run();
    }
    await database.db
      .prepare(
        `INSERT INTO email_job (id, account_id, type, recipient_email_normalized, template_data_json,
       idempotency_key, priority, status, scheduled_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, '{}', ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(
        id,
        accountId,
        type,
        recipient,
        `key_${id}`,
        priority,
        "2026-09-22T07:00:00.000Z",
        "2026-09-20T07:00:00.000Z",
        "2026-09-20T07:00:00.000Z",
      )
      .run();
  }
});
