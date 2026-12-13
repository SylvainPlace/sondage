// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createCockpitHandler } from "./cockpit-http";

describe("GET /api/cockpit", () => {
  let database: D1TestDatabase;
  let session: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    const accounts = new AccountRepository(database.db);
    await accounts.createEligible({
      id: "account_1",
      email: "sophie@example.org",
      now: "2024-01-01T08:00:00.000Z",
    });
    await accounts.activate("account_1", "firebase_1", "2024-01-01T08:01:00.000Z");
    await database.db
      .prepare(
        `INSERT INTO alumni_profile (account_id, display_name, graduation_year, specialty, additional_degrees,
        created_at, updated_at) VALUES ('account_1', 'Sophie Martin', 2018, 'Data', '[]', ?, ?)`,
      )
      .bind("2024-01-01T08:00:00.000Z", "2024-01-01T08:00:00.000Z")
      .run();
    await database.db
      .prepare(
        `INSERT INTO professional_activity (id, account_id, occupation_category_id, employer_name,
        started_on, is_primary, created_at, updated_at)
       VALUES ('activity_1', 'account_1', 'occupation_backend', 'NIL', '2024-01-01', 1, ?, ?)`,
      )
      .bind("2024-01-01T08:00:00.000Z", "2024-01-01T08:00:00.000Z")
      .run();
    await insertSnapshot("snapshot_old", "2025-06-01", "Software Engineer", 50_000);
    await insertSnapshot("snapshot_new", "2026-07-18", "Lead Software Engineer", 55_000);
    await database.db
      .prepare(
        `INSERT INTO activity_confirmation (id, activity_id, confirmed_on, recorded_at, account_id)
       VALUES ('confirmation_1', 'activity_1', '2026-07-18', ?, 'account_1')`,
      )
      .bind("2026-07-18T08:00:00.000Z")
      .run();
    session = await issueSession(new SessionRepository(database.db), {
      accountId: "account_1",
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:00:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("returns the principal situation and its real change while keeping a rare comparison masked", async () => {
    const response = await createCockpitHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    })(
      new Request("https://alumni.test/api/cockpit", {
        headers: { cookie: `__Host-alumni_session=${session.token}` },
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(body).toMatchObject({
      profile: { displayName: "Sophie Martin", graduationYear: 2018 },
      primaryActivity: {
        id: "activity_1",
        jobTitle: "Lead Software Engineer",
        employerName: "NIL",
        freshness: "recent",
        lastConfirmedOn: "2026-07-18",
        snapshot: { observedOn: "2026-07-18", fixedCompensationEuros: 55_000 },
      },
      change: {
        previousObservedOn: "2025-06-01",
        fixedCompensationDeltaEuros: 5_000,
        totalCompensationDeltaEuros: 5_000,
        jobTitleChanged: true,
      },
      comparison: { suppressed: true },
    });
    expect(body.comparison).not.toHaveProperty("sampleSize");
  });

  it("compares personal salary, remote work and leave with confidential group repères", async () => {
    const accounts = new AccountRepository(database.db);
    for (const index of [2, 3]) {
      const accountId = `account_${index}`;
      await accounts.createEligible({
        id: accountId,
        email: `alumni${index}@example.org`,
        now: "2024-01-01T08:00:00.000Z",
      });
      await accounts.activate(accountId, `firebase_${index}`, "2024-01-01T08:01:00.000Z");
      await database.db
        .prepare(
          `INSERT INTO alumni_profile (account_id, display_name, graduation_year, specialty, additional_degrees, created_at, updated_at)
         VALUES (?, ?, 2018, 'Data', '[]', '2024-01-01T08:00:00.000Z', '2024-01-01T08:00:00.000Z')`,
        )
        .bind(accountId, `Alumni ${index}`)
        .run();
      await database.db
        .prepare(
          `INSERT INTO professional_activity (id, account_id, occupation_category_id, employer_name, started_on, is_primary, created_at, updated_at)
         VALUES (?, ?, 'occupation_backend', 'NIL', '2024-01-01', 1, '2024-01-01T08:00:00.000Z', '2024-01-01T08:00:00.000Z')`,
        )
        .bind(`activity_${index}`, accountId)
        .run();
      await database.db
        .prepare(
          `INSERT INTO situation_snapshot (id, activity_id, observed_on, recorded_at, job_title,
         employment_relation, sector_category_id, employment_country_code, fixed_compensation_minor,
         compensation_currency, fixed_compensation_eur_minor, variable_compensation_eur_minor,
         total_compensation_fte_eur_minor, work_ratio_basis_points, weekly_minutes, work_mode, source, updated_at)
         VALUES (?, ?, '2026-07-18', '2026-07-18T08:00:00.000Z', 'Engineer', 'permanent',
         'sector_technology', 'FR', ?, 'EUR', ?, 0, ?, 10000, 2100, 'hybrid', 'alumni', '2026-07-18T08:00:00.000Z')`,
        )
        .bind(
          `snapshot_${index}`,
          `activity_${index}`,
          (50_000 + index * 10_000) * 100,
          (50_000 + index * 10_000) * 100,
          (50_000 + index * 10_000) * 100,
        )
        .run();
    }
    for (const [snapshotId, remote, leave] of [
      ["snapshot_new", 2, 8],
      ["snapshot_2", 3, 12],
      ["snapshot_3", 4, 20],
    ] as const) {
      for (const [categoryId, value] of [
        ["benefit_remote", remote],
        ["benefit_leave", leave],
      ] as const) {
        await database.db
          .prepare(
            `INSERT INTO snapshot_benefit (id, snapshot_id, category_id, numeric_value_scaled, scale, created_at)
           VALUES (?, ?, ?, ?, 1, '2026-07-18T08:00:00.000Z')`,
          )
          .bind(`${snapshotId}_${categoryId}`, snapshotId, categoryId, value)
          .run();
      }
    }

    const response = await createCockpitHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    })(
      new Request("https://alumni.test/api/cockpit", {
        headers: { cookie: `__Host-alumni_session=${session.token}` },
      }),
    );
    const body = await response.json();

    expect(body.comparison).toMatchObject({
      suppressed: false,
      sampleSize: 3,
      medianTotalCompensationEuros: 70_000,
      criteria: ["Même métier", "France", "Temps plein", "Même période de diplôme"],
      metrics: {
        remote: { own: 2, group: 3 },
        leave: { own: 8, group: 12 },
      },
    });
  });

  async function insertSnapshot(id: string, observedOn: string, title: string, fixedEuros: number) {
    await database.db
      .prepare(
        `INSERT INTO situation_snapshot (id, activity_id, observed_on, recorded_at, job_title,
        employment_relation, sector_category_id, employment_country_code,
        fixed_compensation_minor, compensation_currency, fixed_compensation_eur_minor,
        variable_compensation_eur_minor, total_compensation_fte_eur_minor,
        work_ratio_basis_points, weekly_minutes, work_mode, source, updated_at)
       VALUES (?, 'activity_1', ?, ?, ?, 'permanent', 'sector_technology', 'FR', ?, 'EUR', ?, 0, ?,
        10000, 2100, 'hybrid', 'alumni', ?)`,
      )
      .bind(
        id,
        observedOn,
        `${observedOn}T08:00:00.000Z`,
        title,
        fixedEuros * 100,
        fixedEuros * 100,
        fixedEuros * 100,
        `${observedOn}T08:00:00.000Z`,
      )
      .run();
  }
});
