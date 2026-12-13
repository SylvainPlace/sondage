// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createEmailAdminHandler } from "./email-admin-http";

describe("admin email automation API", () => {
  let database: D1TestDatabase;
  let session: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({
      id: "admin_1",
      email: "admin@example.org",
      role: "admin",
      now: "2026-09-01T08:00:00.000Z",
    });
    await accounts.activate("admin_1", "firebase_admin", "2026-09-01T08:01:00.000Z");
    await accounts.createEligible({
      id: "eligible_1",
      email: "invitee@example.org",
      now: "2026-09-01T08:00:00.000Z",
    });
    session = await issueSession(new SessionRepository(database.db), {
      accountId: "admin_1",
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:55:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("schedules one invitation and at most one optional reminder idempotently", async () => {
    const handler = createEmailAdminHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
      createJobId: (() => {
        let index = 0;
        return () => `job_${++index}`;
      })(),
    });
    const body = {
      accountIds: ["eligible_1"],
      scheduledAt: "2026-09-23T08:00:00.000Z",
      reminderAt: "2026-10-07T08:00:00.000Z",
    };

    expect(
      (await handler(adminRequest("POST", "/api/admin/emails/invitations", body))).status,
    ).toBe(201);
    const duplicate = await handler(adminRequest("POST", "/api/admin/emails/invitations", body));
    expect(await duplicate.json()).toEqual({ scheduled: 0, unchanged: 2 });
    const overview = await handler(adminRequest("GET", "/api/admin/emails"));
    const payload = await overview.json();
    expect(payload.candidates).toEqual([
      { accountId: "eligible_1", email: "invitee@example.org", status: "eligible" },
    ]);
    expect(payload.jobs).toMatchObject([
      { type: "invitation", status: "pending", recipientEmail: "invitee@example.org" },
      { type: "invitation_reminder", status: "pending", recipientEmail: "invitee@example.org" },
    ]);
  });

  it("pauses and resumes campaigns while updating safe quota configuration", async () => {
    const handler = createEmailAdminHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    });
    const response = await handler(
      adminRequest("PUT", "/api/admin/emails/configuration", {
        invitationsPaused: false,
        remindersPaused: true,
        invitationDailyLimit: 12,
        reminderDailyLimit: 7,
        transactionalDailyReserve: 20,
        providerDailyLimit: 100,
        reminderAfterMonths: 13,
        reminderRepeatMonths: 6,
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      configuration: {
        invitationsPaused: false,
        remindersPaused: true,
        invitationDailyLimit: 12,
        reminderDailyLimit: 7,
      },
    });
  });

  function adminRequest(method: "GET" | "POST" | "PUT", path: string, body?: object) {
    return new Request(`https://alumni.test${path}`, {
      method,
      headers: {
        cookie: `__Host-alumni_session=${session.token}; __Host-alumni_csrf=${session.csrfToken}`,
        origin: "https://alumni.test",
        "x-csrf-token": session.csrfToken,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
});
