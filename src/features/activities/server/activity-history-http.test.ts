// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createWhitelistHttpHandler } from "@/features/accounts/server/whitelist-http";
import { createActivitiesHandler } from "@/features/activities/server/activities-http";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createActivityHistoryHandler, type ActivitySnapshotInput } from "./activity-history-http";
import { createActivityConfirmationHandler } from "./activity-confirmation-http";

describe("activity history and confirmation HTTP", () => {
  let database: D1TestDatabase;
  let session: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    const importWhitelist = createWhitelistHttpHandler({
      db: database.db,
      createId: () => "account_alice",
    });
    await importWhitelist(
      jsonRequest("https://alumni.test/api/admin/accounts/import", "POST", {
        emails: ["alice@example.org"],
      }),
    );
    await new AccountRepository(database.db).activate(
      "account_alice",
      "firebase_alice",
      "2026-09-19T08:00:00.000Z",
    );
    session = await issueSession(new SessionRepository(database.db), {
      accountId: "account_alice",
      pepper: "session-pepper",
      now: new Date("2026-09-19T09:00:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("adds a successive snapshot without overwriting the previous one", async () => {
    await createInitialActivity(database, session);
    const history = createActivityHistoryHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
      createSnapshotId: () => "snapshot_alice_2",
    });

    const response = await history(
      authenticatedRequest("POST", session, {
        ...snapshotInput,
        observedOn: "2026-09-20",
        fixedCompensationEuros: 58_000,
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      snapshot: { id: "snapshot_alice_2", fixedCompensationEuros: 58_000 },
    });

    const listing = await history(authenticatedRequest("GET", session));
    await expect(listing.json()).resolves.toMatchObject({
      snapshots: [
        { id: "snapshot_alice_2", fixedCompensationEuros: 58_000 },
        { id: "snapshot_alice_1", fixedCompensationEuros: 52_000 },
      ],
      confirmations: [],
    });
    const count = await database.db
      .prepare("SELECT COUNT(*) AS count FROM situation_snapshot WHERE activity_id = ?")
      .bind("activity_alice_1")
      .first<{ count: number }>();
    expect(count).toEqual({ count: 2 });
  });

  it("records a repeated confirmation once and does not duplicate the snapshot", async () => {
    await createInitialActivity(database, session);
    const confirmation = createActivityConfirmationHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
      createConfirmationId: () => "confirmation_alice_1",
    });

    const first = await confirmation(
      authenticatedRequest(
        "POST",
        session,
        { confirmedOn: "2026-09-20" },
        "/api/activities/activity_alice_1/confirm",
      ),
    );
    const repeated = await confirmation(
      authenticatedRequest(
        "POST",
        session,
        { confirmedOn: "2026-09-20" },
        "/api/activities/activity_alice_1/confirm",
      ),
    );

    expect(first.status).toBe(201);
    expect(repeated.status).toBe(200);
    await expect(repeated.json()).resolves.toMatchObject({
      confirmation: { id: "confirmation_alice_1", confirmedOn: "2026-09-20" },
    });
    const history = createActivityHistoryHandler({
      db: database.db,
      sessionPepper: "session-pepper",
    });
    const listing = await history(authenticatedRequest("GET", session));
    await expect(listing.json()).resolves.toMatchObject({
      snapshots: [{ id: "snapshot_alice_1" }],
      confirmations: [{ id: "confirmation_alice_1", confirmedOn: "2026-09-20" }],
      freshness: { lastUpdatedOn: "2026-09-20", status: "recent" },
    });
    const counts = await database.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM situation_snapshot WHERE activity_id = ?) AS snapshots,
           (SELECT COUNT(*) FROM activity_confirmation WHERE activity_id = ?) AS confirmations`,
      )
      .bind("activity_alice_1", "activity_alice_1")
      .first<{ snapshots: number; confirmations: number }>();
    expect(counts).toEqual({ snapshots: 1, confirmations: 1 });
  });

  it("requires ownership and an open activity for history mutations", async () => {
    await createInitialActivity(database, session);
    const importWhitelist = createWhitelistHttpHandler({
      db: database.db,
      createId: () => "account_bob",
    });
    await importWhitelist(
      jsonRequest("https://alumni.test/api/admin/accounts/import", "POST", {
        emails: ["bob@example.org"],
      }),
    );
    await new AccountRepository(database.db).activate(
      "account_bob",
      "firebase_bob",
      "2026-09-19T10:05:00.000Z",
    );
    const bobSession = await issueSession(new SessionRepository(database.db), {
      accountId: "account_bob",
      pepper: "session-pepper",
      now: new Date("2026-09-19T10:10:00.000Z"),
    });
    const history = createActivityHistoryHandler({
      db: database.db,
      sessionPepper: "session-pepper",
    });
    const confirmation = createActivityConfirmationHandler({
      db: database.db,
      sessionPepper: "session-pepper",
    });

    expect((await history(authenticatedRequest("GET", bobSession))).status).toBe(404);
    expect((await history(authenticatedRequest("POST", bobSession, snapshotInput))).status).toBe(
      404,
    );
    expect(
      (
        await confirmation(
          authenticatedRequest("POST", bobSession, {}, "/api/activities/activity_alice_1/confirm"),
        )
      ).status,
    ).toBe(404);

    await database.db
      .prepare("UPDATE professional_activity SET ended_on = ? WHERE id = ?")
      .bind("2026-09-20", "activity_alice_1")
      .run();
    const closedHistory = await history(authenticatedRequest("GET", session));
    await expect(closedHistory.json()).resolves.toMatchObject({
      freshness: { status: "historical" },
    });
    expect((await history(authenticatedRequest("POST", session, snapshotInput))).status).toBe(409);
    expect(
      (
        await confirmation(
          authenticatedRequest("POST", session, {}, "/api/activities/activity_alice_1/confirm"),
        )
      ).status,
    ).toBe(409);
  });

  it("validates snapshot fields and rejects unauthenticated requests", async () => {
    await createInitialActivity(database, session);
    const history = createActivityHistoryHandler({
      db: database.db,
      sessionPepper: "session-pepper",
    });
    const invalid = await history(
      authenticatedRequest("POST", session, {
        ...snapshotInput,
        observedOn: "not-a-date",
        employmentCountryCode: "France",
        fixedCompensationEuros: -1,
        variableCompensationKnown: true,
      }),
    );
    expect(invalid.status).toBe(422);
    await expect(invalid.json()).resolves.toMatchObject({
      error: {
        code: "invalid_snapshot",
        fields: {
          observedOn: expect.any(String),
          employmentCountryCode: expect.any(String),
          fixedCompensationEuros: expect.any(String),
          variableCompensationEuros: expect.any(String),
        },
      },
    });
    expect(
      (
        await history(
          new Request("https://alumni.test/api/activities/activity_alice_1/snapshots", {
            method: "GET",
          }),
        )
      ).status,
    ).toBe(401);
  });

  it("normalizes currency, work schedule, remote work and typed benefits through HTTP", async () => {
    await createInitialActivity(database, session);
    const benefitIds = ["remote", "meal", "car", "leave", "profit", "other"];
    const history = createActivityHistoryHandler({
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-20T10:00:00.000Z"),
      createSnapshotId: () => "snapshot_alice_2",
      createBenefitId: () => `benefit_${benefitIds.shift() ?? "fallback"}`,
      exchangeRateProvider: async ({ currency, observedOn }) => ({
        currency,
        rateMillionths: 920_000,
        rateDate: observedOn,
        source: "test-ecb-fixture",
      }),
    });

    const response = await history(
      authenticatedRequest("POST", session, {
        employmentRelation: "permanent",
        organizationNature: "private",
        jobTitle: "Développeuse backend",
        sectorCategoryId: "sector_technology",
        employmentCountryCode: "FR",
        observedOn: "2026-09-20",
        compensationCurrency: "USD",
        fixedCompensationAmount: 50_000,
        variableCompensationKnown: true,
        variableCompensationAmount: 0,
        workRatioPercent: 80,
        weeklyHours: 28,
        workMode: "hybrid",
        remoteDaysPerWeek: 2.5,
        benefits: [
          { categoryId: "benefit_remote", numericValue: 2.5 },
          {
            categoryId: "benefit_meal",
            amount: 10.5,
            currency: "EUR",
            employerSharePercent: 60,
          },
          { categoryId: "benefit_car", present: true },
          { categoryId: "benefit_leave", numericValue: 12 },
          { categoryId: "benefit_profit", amount: 2_000, currency: "USD" },
          { categoryId: "benefit_other", textValue: "Budget sport", rawLabel: "Sport" },
        ],
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      snapshot: {
        fixedCompensation: { amount: 50_000, minor: 5_000_000, currency: "USD" },
        variableCompensation: { known: true, amount: 0, minor: 0, currency: "USD" },
        conversion: {
          fixedEurMinor: 4_600_000,
          variableEurMinor: 0,
          rateMillionths: 920_000,
          rateDate: "2026-09-20",
          source: "test-ecb-fixture",
        },
        workSchedule: {
          workRatioPercent: 80,
          weeklyHours: 28,
          fullTimeEquivalentEurMinor: 5_750_000,
          workMode: "hybrid",
          remoteDaysPerWeek: 2.5,
        },
        benefits: [
          expect.objectContaining({ categoryId: "benefit_remote", numericValue: 2.5 }),
          expect.objectContaining({
            categoryId: "benefit_meal",
            amount: 10.5,
            currency: "EUR",
            employerSharePercent: 60,
          }),
          expect.objectContaining({ categoryId: "benefit_car", present: true }),
          expect.objectContaining({ categoryId: "benefit_leave", numericValue: 12 }),
          expect.objectContaining({
            categoryId: "benefit_profit",
            amount: 2_000,
            currency: "USD",
          }),
          expect.objectContaining({
            categoryId: "benefit_other",
            textValue: "Budget sport",
            rawLabel: "Sport",
          }),
        ],
      },
    });

    const listing = await history(authenticatedRequest("GET", session));
    const body = (await listing.json()) as {
      snapshots: Array<{
        variableCompensation: { known: boolean; amount: number | null };
      }>;
    };
    expect(body.snapshots.map((item) => item.variableCompensation)).toEqual([
      { known: true, amount: 0, minor: 0, currency: "USD" },
      { known: false, amount: null, minor: null, currency: "EUR" },
    ]);
  });
});

const snapshotInput: ActivitySnapshotInput = {
  employmentRelation: "permanent",
  organizationNature: null,
  jobTitle: "Développeuse backend",
  sectorCategoryId: "sector_technology",
  employmentCountryCode: "FR",
  observedOn: "2026-09-15",
  fixedCompensationEuros: 52_000,
  variableCompensationKnown: false,
};

async function createInitialActivity(
  database: D1TestDatabase,
  session: IssuedSession,
): Promise<void> {
  const activities = createActivitiesHandler({
    db: database.db,
    sessionPepper: "session-pepper",
    now: () => new Date("2026-09-19T10:00:00.000Z"),
    createActivityId: () => "activity_alice_1",
    createSnapshotId: () => "snapshot_alice_1",
  });
  await activities(
    authenticatedRequest("POST", session, {
      employmentRelation: "permanent",
      domainCategoryId: "domain_software",
      occupationCategoryId: "occupation_backend",
      jobTitle: snapshotInput.jobTitle,
      sectorCategoryId: snapshotInput.sectorCategoryId,
      employmentCountryCode: snapshotInput.employmentCountryCode,
      observedOn: snapshotInput.observedOn,
      fixedCompensationEuros: snapshotInput.fixedCompensationEuros,
      variableCompensationKnown: snapshotInput.variableCompensationKnown,
    }),
  );
}

function authenticatedRequest(
  method: "GET" | "POST",
  issuedSession: IssuedSession,
  body?: object,
  path = "/api/activities/activity_alice_1/snapshots",
): Request {
  const init: RequestInit = {
    method,
    headers: {
      cookie: `__Host-alumni_session=${issuedSession.token}; __Host-alumni_csrf=${issuedSession.csrfToken}`,
      origin: "https://alumni.test",
      "x-csrf-token": issuedSession.csrfToken,
      "content-type": "application/json",
    },
  };
  if (body) init.body = JSON.stringify(body);
  return new Request(`https://alumni.test${path}`, init);
}

function jsonRequest(url: string, method: string, body: object): Request {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
