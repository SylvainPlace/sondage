// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createDeletionHandler, processDeletionRequest } from "./deletion-http";

describe("suppression et anonymisation", () => {
  let database: D1TestDatabase;
  let alice: IssuedSession;
  let admin: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    await createAccount("account_alice", "alice@example.org", "alumni");
    await createAccount("account_admin", "admin@example.org", "admin");
    alice = await createSession("account_alice");
    admin = await createSession("account_admin");
  });

  afterEach(async () => database.dispose());

  it("lets a recently reauthenticated alumni request then cancel deletion before processing", async () => {
    const handler = createDeletionHandler({
      ...dependencies(),
      createRequestId: () => "deletion_alice",
    });
    const created = await handler(sessionRequest(alice, "POST", "/api/deletion-request"));
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toEqual({
      request: {
        id: "deletion_alice",
        status: "pending",
        requestedAt: "2026-09-22T10:00:00.000Z",
        dueAt: "2026-10-22T10:00:00.000Z",
      },
    });

    const cancelled = await handler(sessionRequest(alice, "DELETE", "/api/deletion-request"));
    expect(cancelled.status).toBe(200);
    await expect(cancelled.json()).resolves.toEqual({
      request: expect.objectContaining({ id: "deletion_alice", status: "cancelled" }),
    });
  });

  it("shows administrators the one-month deadline and processing states without career data", async () => {
    const handler = createDeletionHandler({
      ...dependencies(),
      createRequestId: () => "deletion_alice",
    });
    await handler(sessionRequest(alice, "POST", "/api/deletion-request"));

    const response = await handler(sessionRequest(admin, "GET", "/api/admin/deletion-requests"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      requests: [
        expect.objectContaining({
          id: "deletion_alice",
          status: "pending",
          dueAt: "2026-10-22T10:00:00.000Z",
        }),
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(/salary|compensation|employer|jobTitle/i);
  });

  it("deletes identifying data, anonymizes safe contributions and rejects unsafe ones", async () => {
    await seedDeletionData();
    const handler = createDeletionHandler({
      ...dependencies(),
      createRequestId: () => "deletion_alice",
    });
    await handler(sessionRequest(alice, "POST", "/api/deletion-request"));

    const report = await processDeletionRequest({
      db: database.db,
      requestId: "deletion_alice",
      processedByAccountId: "account_admin",
      now: new Date("2026-09-23T10:00:00.000Z"),
      createAnonymousId: () => "anonymous_new_id",
      createAuditId: () => "audit_deletion",
    });

    expect(report).toEqual({
      requestId: "deletion_alice",
      status: "completed",
      anonymizedContributionCount: 1,
      deletedContributionCount: 1,
    });
    expect(await count("account", "id = 'account_alice'")).toBe(0);
    expect(await count("user_session", "account_id = 'account_alice'")).toBe(0);
    expect(await count("alumni_profile", "account_id = 'account_alice'")).toBe(0);
    expect(await count("directory_consent", "account_id = 'account_alice'")).toBe(0);
    expect(await count("professional_activity", "account_id = 'account_alice'")).toBe(0);
    expect(await count("idea_vote", "account_id = 'account_alice'")).toBe(0);
    const idea = await database.db
      .prepare("SELECT author_account_id FROM idea WHERE id = 'idea_alice'")
      .first<{ author_account_id: string | null }>();
    expect(idea).toEqual({ author_account_id: null });
    const contribution = await database.db
      .prepare("SELECT * FROM anonymous_contribution WHERE id = 'anonymous_new_id'")
      .first<Record<string, unknown>>();
    expect(contribution).toMatchObject({
      source_kind: "account_deletion",
      observation_month: "2026-08-01",
      graduation_year_band: "2015-2019",
      country_code: null,
      region_group: "europe",
      fixed_compensation_band_eur: "50000-69999",
      work_ratio_band: "full_time",
    });
    expect(JSON.stringify(contribution)).not.toMatch(/Secret Corp|Paris|Staff Engineer|alice/i);
    const audit = await database.db
      .prepare("SELECT metadata_json FROM admin_audit_log WHERE id = 'audit_deletion'")
      .first<{ metadata_json: string }>();
    expect(JSON.parse(audit?.metadata_json ?? "{}")).toEqual({
      anonymizedContributionCount: 1,
      deletedContributionCount: 1,
    });
  });

  function dependencies() {
    return {
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    };
  }

  async function createAccount(id: string, email: string, role: "alumni" | "admin") {
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({ id, email, role, now: "2026-09-22T08:00:00.000Z" });
    await accounts.activate(id, `firebase_${id}`, "2026-09-22T08:05:00.000Z");
  }

  async function createSession(accountId: string) {
    return issueSession(new SessionRepository(database.db), {
      accountId,
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:55:00.000Z"),
      authenticatedAt: new Date("2026-09-22T09:55:00.000Z"),
    });
  }

  async function seedDeletionData() {
    await database.db.batch([
      database.db.prepare(
        `INSERT INTO alumni_profile (
           account_id, display_name, graduation_year, created_at, updated_at
         ) VALUES ('account_alice', 'Alice Secret', 2018,
                   '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ),
      database.db.prepare(
        `INSERT INTO directory_consent (account_id, consented_at, updated_at)
         VALUES ('account_alice', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ),
      database.db.prepare(
        `INSERT INTO professional_activity (
           id, account_id, occupation_category_id, employer_name, started_on, is_primary,
           created_at, updated_at
         ) VALUES ('activity_safe', 'account_alice', 'occupation_backend', 'Secret Corp',
                   '2024-01-01', 1, '2024-01-01T00:00:00.000Z', '2026-08-15T00:00:00.000Z')`,
      ),
      database.db.prepare(
        `INSERT INTO situation_snapshot (
           id, activity_id, observed_on, recorded_at, job_title, employment_relation,
           sector_category_id, employment_country_code, work_region_code, work_city,
           fixed_compensation_eur_minor, total_compensation_fte_eur_minor,
           work_ratio_basis_points, updated_at
         ) VALUES ('snapshot_safe', 'activity_safe', '2026-08-15',
                   '2026-08-15T00:00:00.000Z', 'Staff Engineer', 'permanent',
                   'sector_technology', 'FR', 'FR-IDF', 'Paris', 6200000,
                   7000000, 10000, '2026-08-15T00:00:00.000Z')`,
      ),
      database.db.prepare(
        `INSERT INTO professional_activity (
           id, account_id, occupation_category_id, employer_name, is_primary,
           created_at, updated_at
         ) VALUES ('activity_unsafe', 'account_alice', 'occupation_backend', 'Tiny Secret', 0,
                   '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z')`,
      ),
      database.db.prepare(
        `INSERT INTO idea (
           id, title, author_account_id, is_public, created_at, updated_at, upvote_count
         ) VALUES ('idea_alice', 'Idée conservée', 'account_alice', 1,
                   '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1)`,
      ),
      database.db.prepare(
        `INSERT INTO idea_vote (idea_id, account_id, created_at)
         VALUES ('idea_alice', 'account_alice', '2026-01-01T00:00:00.000Z')`,
      ),
    ]);
  }

  async function count(table: string, where: string) {
    const result = await database.db
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`)
      .first<{ count: number }>();
    return result?.count ?? 0;
  }
});

function sessionRequest(session: IssuedSession, method: string, path: string) {
  return new Request(`https://alumni.test${path}`, {
    method,
    headers: {
      cookie: `__Host-alumni_session=${session.token}; __Host-alumni_csrf=${session.csrfToken}`,
      origin: "https://alumni.test",
      "x-csrf-token": session.csrfToken,
    },
  });
}
