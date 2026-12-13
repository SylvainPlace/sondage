// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import type { EmailMessage } from "@/lib/services/external-services";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createAccountsAdminHandler } from "./accounts-admin-http";

describe("administration des comptes", () => {
  let database: D1TestDatabase;
  let adminSession: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    await createAccount("account_admin", "admin@example.org", "active", "admin");
    await createAccount("account_alice", "alice@example.org", "active", "alumni");
    await createAccount("account_bob", "bob@example.org", "eligible", "alumni");
    adminSession = await issueSession(new SessionRepository(database.db), {
      accountId: "account_admin",
      pepper: "session-pepper",
      now: new Date("2026-09-21T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-21T09:55:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("lists access states for a recently reauthenticated administrator without career data", async () => {
    const handler = createAccountsAdminHandler(dependencies());

    const response = await handler(adminRequest("GET", "/api/admin/accounts"));
    const body = (await response.json()) as { accounts: Array<Record<string, unknown>> };

    expect(response.status).toBe(200);
    expect(body.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "account_alice",
          email: "alice@example.org",
          role: "alumni",
          status: "active",
        }),
        expect.objectContaining({
          id: "account_bob",
          email: "bob@example.org",
          role: "alumni",
          status: "eligible",
        }),
      ]),
    );
    expect(JSON.stringify(body)).not.toMatch(
      /compensation|salary|variable|benefit|jobTitle|employer/i,
    );
  });

  it("rejects an alumni and an administrator whose reauthentication is too old", async () => {
    const alumniSession = await issueSession(new SessionRepository(database.db), {
      accountId: "account_alice",
      pepper: "session-pepper",
      now: new Date("2026-09-21T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-21T09:55:00.000Z"),
    });
    const oldAdminSession = await issueSession(new SessionRepository(database.db), {
      accountId: "account_admin",
      pepper: "session-pepper",
      now: new Date("2026-09-21T09:00:00.000Z"),
      authenticatedAt: new Date("2026-09-21T09:00:00.000Z"),
    });
    const handler = createAccountsAdminHandler(dependencies());

    expect((await handler(sessionRequest(alumniSession))).status).toBe(403);
    expect((await handler(sessionRequest(oldAdminSession))).status).toBe(428);
  });

  it("imports a normalized whitelist idempotently with counters, anomalies and an audit event", async () => {
    const handler = createAccountsAdminHandler({
      ...dependencies(),
      createAccountId: (email: string) => `account_${email.split("@")[0]}`,
      createAuditId: () => "audit_import_1",
    });

    const response = await handler(
      adminRequest("POST", "/api/admin/accounts/import", {
        emails: [" Carol@Example.org ", "BOB@example.org", "invalid", "carol@example.org", 42],
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      received: 5,
      unique: 2,
      created: 1,
      unchanged: 1,
      invalid: 2,
      duplicates: 1,
      anomalies: [
        { index: 2, reason: "invalid_email" },
        { index: 4, reason: "not_a_string" },
      ],
    });
    expect(await new AccountRepository(database.db).findByEmail("carol@example.org")).toMatchObject(
      {
        id: "account_carol",
        status: "eligible",
      },
    );
    const audit = await database.db
      .prepare(
        "SELECT actor_account_id, action, target_type, target_id, metadata_json FROM admin_audit_log WHERE id = ?",
      )
      .bind("audit_import_1")
      .first<Record<string, string | null>>();
    expect(audit).toMatchObject({
      actor_account_id: "account_admin",
      action: "account.whitelist_import",
      target_type: "account_collection",
      target_id: null,
    });
    expect(JSON.parse(audit!.metadata_json!)).toMatchObject({
      created: 1,
      unchanged: 1,
      invalid: 2,
    });
  });

  it("suspends and reactivates an account, revokes its sessions immediately and audits both results", async () => {
    const alumniSession = await issueSession(new SessionRepository(database.db), {
      accountId: "account_alice",
      pepper: "session-pepper",
      now: new Date("2026-09-21T09:50:00.000Z"),
    });
    let auditNumber = 0;
    const handler = createAccountsAdminHandler({
      ...dependencies(),
      createAuditId: () => `audit_access_${++auditNumber}`,
    });

    const suspended = await handler(
      adminRequest("PATCH", "/api/admin/accounts/account_alice", { status: "suspended" }),
    );
    expect(suspended.status).toBe(200);
    await expect(suspended.json()).resolves.toMatchObject({
      account: { id: "account_alice", status: "suspended" },
    });
    const revokedSession = await database.db
      .prepare("SELECT revoked_at, revoke_reason FROM user_session WHERE id = ?")
      .bind(alumniSession.id)
      .first<{ revoked_at: string | null; revoke_reason: string | null }>();
    expect(revokedSession).toMatchObject({
      revoked_at: "2026-09-21T10:00:00.000Z",
      revoke_reason: "admin_suspension",
    });

    const reactivated = await handler(
      adminRequest("PATCH", "/api/admin/accounts/account_alice", { status: "active" }),
    );
    expect(reactivated.status).toBe(200);
    await expect(reactivated.json()).resolves.toMatchObject({
      account: { id: "account_alice", status: "active" },
    });
    const audits = await database.db
      .prepare(
        "SELECT action, target_id, metadata_json FROM admin_audit_log WHERE target_id = ? ORDER BY occurred_at, id",
      )
      .bind("account_alice")
      .all<{ action: string; target_id: string; metadata_json: string }>();
    expect(
      audits.results.map((audit) => [audit.action, JSON.parse(audit.metadata_json).result]),
    ).toEqual([
      ["account.suspend", "success"],
      ["account.reactivate", "success"],
    ]);
  });

  it("changes an address only after the new address is verified and refuses duplicates", async () => {
    const emails: EmailMessage[] = [];
    const identityChanges: Array<{ uid: string; emailNormalized: string }> = [];
    let auditNumber = 0;
    const handler = createAccountsAdminHandler({
      ...dependencies(),
      verificationPepper: "verification-pepper",
      email: {
        async send(message) {
          emails.push(message);
          return { messageId: "email_change_1" };
        },
      },
      identity: {
        async updateEmail(input) {
          identityChanges.push(input);
        },
      },
      createChallengeId: () => "email_change_challenge_1",
      createCode: () => "845219",
      createAuditId: () => `audit_email_${++auditNumber}`,
    });

    const duplicate = await handler(
      adminRequest("POST", "/api/admin/accounts/account_alice/email-change", {
        email: " BOB@example.org ",
      }),
    );
    expect(duplicate.status).toBe(409);
    expect(emails).toHaveLength(0);

    const requested = await handler(
      adminRequest("POST", "/api/admin/accounts/account_alice/email-change", {
        email: " Alice.New@Example.org ",
      }),
    );
    expect(requested.status).toBe(202);
    expect(emails).toEqual([
      expect.objectContaining({
        to: "alice.new@example.org",
        template: "email-change-code",
        variables: { code: "845219", expiresInMinutes: "10" },
      }),
    ]);
    expect(
      (await new AccountRepository(database.db).findById("account_alice"))?.emailNormalized,
    ).toBe("alice@example.org");

    const rejectedCode = await handler(
      adminRequest("PUT", "/api/admin/accounts/account_alice/email-change", {
        email: "alice.new@example.org",
        code: "000000",
      }),
    );
    expect(rejectedCode.status).toBe(400);

    const completed = await handler(
      adminRequest("PUT", "/api/admin/accounts/account_alice/email-change", {
        email: "alice.new@example.org",
        code: "845219",
      }),
    );
    expect(completed.status).toBe(200);
    await expect(completed.json()).resolves.toMatchObject({
      account: { id: "account_alice", email: "alice.new@example.org" },
    });
    expect(identityChanges).toEqual([
      { uid: "firebase_account_alice", emailNormalized: "alice.new@example.org" },
    ]);
    expect(
      (await new AccountRepository(database.db).findById("account_alice"))?.emailNormalized,
    ).toBe("alice.new@example.org");
    const audits = await database.db
      .prepare(
        "SELECT action, metadata_json FROM admin_audit_log WHERE target_id = 'account_alice' ORDER BY id",
      )
      .all<{ action: string; metadata_json: string }>();
    expect(audits.results.map(({ action }) => action)).toEqual([
      "account.email_change_rejected",
      "account.email_change_request",
      "account.email_change_rejected",
      "account.email_change_complete",
    ]);
    expect(audits.results.every(({ metadata_json }) => JSON.parse(metadata_json).result)).toBe(
      true,
    );
  });

  it("exposes no administrator contract for changing an alumni activity or situation snapshot", async () => {
    const handler = createAccountsAdminHandler(dependencies());

    const activityResponse = await handler(
      adminRequest("PATCH", "/api/admin/accounts/account_alice/activities/activity_1", {
        jobTitle: "Titre imposé",
      }),
    );
    const snapshotResponse = await handler(
      adminRequest("PATCH", "/api/admin/accounts/account_alice/snapshots/snapshot_1", {
        fixedCompensationAmount: 1,
      }),
    );

    expect(activityResponse.status).toBe(405);
    expect(snapshotResponse.status).toBe(405);
  });

  function dependencies(now = "2026-09-21T10:00:00.000Z") {
    return {
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date(now),
    };
  }

  function adminRequest(method: string, path: string, body?: object): Request {
    return sessionRequest(adminSession, method, path, body);
  }

  function sessionRequest(
    session: IssuedSession,
    method = "GET",
    path = "/api/admin/accounts",
    body?: object,
  ): Request {
    const init: RequestInit = {
      method,
      headers: {
        cookie: `__Host-alumni_session=${session.token}; __Host-alumni_csrf=${session.csrfToken}`,
        origin: "https://alumni.test",
        "x-csrf-token": session.csrfToken,
        "content-type": "application/json",
      },
    };
    if (body) init.body = JSON.stringify(body);
    return new Request(`https://alumni.test${path}`, init);
  }

  async function createAccount(
    id: string,
    email: string,
    status: "eligible" | "active",
    role: "alumni" | "admin",
  ) {
    const repository = new AccountRepository(database.db);
    await repository.createEligible({
      id,
      email,
      role,
      now: "2026-09-20T08:00:00.000Z",
    });
    if (status === "active") {
      await repository.activate(id, `firebase_${id}`, "2026-09-20T08:05:00.000Z");
    }
  }
});
