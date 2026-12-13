// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AccountRepository } from "@/features/accounts/server/account-repository";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { issueSession, type IssuedSession } from "@/features/accounts/server/session-service";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { createStatisticsHandler } from "./statistics-http";

describe("POST /api/statistics", () => {
  let database: D1TestDatabase;
  let session: IssuedSession;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    await seedCurrentAlumni(2);
    await seedHistoricalReference();
    session = await issueSession(new SessionRepository(database.db), {
      accountId: "account_1",
      pepper: "session-pepper",
      now: new Date("2026-09-22T09:00:00.000Z"),
    });
  });

  afterEach(async () => database.dispose());

  it("filters exact graduation years and masks small historical groups", async () => {
    await database.db.prepare("UPDATE legacy_survey_response SET graduation_year=2023").run();
    const handler = createStatisticsHandler(dependencies());
    const select = async (year: string) =>
      (
        await handler(
          statisticsRequest({
            dimensions: [],
            measures: ["total_compensation"],
            period: "historical",
            filters: { graduationYears: [year] },
          }),
        )
      ).json();
    expect(await select("2023")).toMatchObject({ historical: { sampleSize: 3 } });
    expect(await select("2024")).toMatchObject({ historical: { sampleSize: 0 } });
    await database.db
      .prepare("UPDATE legacy_survey_response SET graduation_year=2024 WHERE id='legacy_1'")
      .run();
    expect(await select("2023")).toMatchObject({
      historical: { sampleSize: 0, totalCompensation: { medianEuros: null } },
    });
  });

  it("masks two distinct current alumni after filtering even when one owns several snapshots", async () => {
    await insertSnapshot("snapshot_1_old", "activity_1", "2025-01-01", 1_000_000);
    const handler = createStatisticsHandler(dependencies());

    const response = await handler(
      statisticsRequest({
        dimensions: [],
        measures: ["fixed_compensation", "total_compensation", "evolution"],
        period: "current_and_historical",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toContain("Cookie");
    expect(body).toEqual({
      mode: "historical_only",
      warning: "Le segment actuel est masqué sous le seuil de trois alumni.",
      current: { suppressed: true, threshold: 3 },
      historical: {
        estimated: true,
        sampleSize: 3,
        fixedCompensation: { medianEuros: 40_000, meanEuros: 40_000 },
        totalCompensation: { medianEuros: 40_000, meanEuros: 40_000 },
      },
      facets: {},
    });
    expect(JSON.stringify(body)).not.toMatch(/snapshot_|activity_|account_|jobTitle|employer/i);
  });

  it.each([
    { count: 3, mode: "mixed_limited", warning: true },
    { count: 7, mode: "mixed_limited", warning: true },
    { count: 8, mode: "current_primary", warning: false },
  ])(
    "returns the expected confidentiality mode for $count distinct alumni",
    async ({ count, mode, warning }) => {
      await seedCurrentAlumni(count - 2, 3);
      const response = await createStatisticsHandler(dependencies())(
        statisticsRequest({
          dimensions: [],
          measures: ["fixed_compensation", "total_compensation", "evolution"],
          period: "current_and_historical",
          filters: { domainCategoryIds: ["domain_software"] },
        }),
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        mode,
        current: {
          suppressed: false,
          sampleSize: count,
          fixedCompensation: { medianEuros: expect.any(Number), meanEuros: expect.any(Number) },
          totalCompensation: { medianEuros: expect.any(Number), meanEuros: expect.any(Number) },
        },
        historical: { estimated: true, sampleSize: 3 },
        evolution: { totalCompensationPercent: expect.any(Number) },
        facets: {},
      });
      expect("warning" in body).toBe(warning);
      expect(JSON.stringify(body)).not.toMatch(/snapshot_|activity_|account_|jobTitle|employer/i);
    },
  );

  it.each([
    { dimensions: ["employer"], measures: ["fixed_compensation"], period: "current", filters: {} },
    { dimensions: [], measures: ["raw_salary"], period: "current", filters: {} },
    { dimensions: [], measures: ["fixed_compensation"], period: "daily", filters: {} },
    {
      dimensions: [],
      measures: ["fixed_compensation"],
      period: "current",
      filters: { city: ["Paris"] },
    },
  ])("rejects statistics contracts outside the whitelist", async (contract) => {
    const response = await createStatisticsHandler(dependencies())(statisticsRequest(contract));

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: { code: "invalid_statistics_query" } });
  });

  it("applies neighboring filters before counting distinct alumni", async () => {
    await seedCurrentAlumni(1, 3);
    await database.db
      .prepare(
        "UPDATE situation_snapshot SET employment_country_code = 'BE' WHERE activity_id = 'activity_3'",
      )
      .run();
    const handler = createStatisticsHandler(dependencies());
    const broad = await handler(
      statisticsRequest({
        dimensions: [],
        measures: ["fixed_compensation"],
        period: "current",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const narrow = await handler(
      statisticsRequest({
        dimensions: [],
        measures: ["fixed_compensation"],
        period: "current",
        filters: { domainCategoryIds: ["domain_software"], employmentCountryCodes: ["FR"] },
      }),
    );

    expect(await broad.json()).toMatchObject({ current: { suppressed: false, sampleSize: 3 } });
    const narrowBody = await narrow.json();
    expect(narrowBody).toMatchObject({ current: { suppressed: true, threshold: 3 } });
    expect(narrowBody.current).not.toHaveProperty("sampleSize");
  });

  it("suppresses rare facet values instead of exposing their counts", async () => {
    await seedCurrentAlumni(6, 3);
    await database.db
      .prepare(
        "UPDATE situation_snapshot SET sector_category_id = 'sector_industry' WHERE activity_id IN ('activity_7', 'activity_8')",
      )
      .run();

    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["sector"],
        measures: ["fixed_compensation"],
        period: "current",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const body = await response.json();

    expect(body.facets).toEqual({
      sector: [
        {
          value: "sector_technology",
          sampleSize: 6,
          fixedCompensation: { medianEuros: 65_000, meanEuros: 65_000 },
          totalCompensation: { medianEuros: 65_000, meanEuros: 65_000 },
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain("sector_industry");
  });

  it("groups France by region and international alumni by country", async () => {
    await seedCurrentAlumni(6, 3);
    await database.db
      .prepare(
        `UPDATE situation_snapshot
         SET work_region_code = CASE
           WHEN activity_id IN ('activity_1', 'activity_2', 'activity_3') THEN 'FR-IDF'
           WHEN activity_id IN ('activity_4', 'activity_5', 'activity_6') THEN 'FR-ARA'
           ELSE NULL
         END,
         employment_country_code = CASE
           WHEN activity_id IN ('activity_7', 'activity_8') THEN 'BE'
           ELSE 'FR'
         END`,
      )
      .run();

    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["geography"],
        measures: ["fixed_compensation"],
        period: "current",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const body = await response.json();

    expect(body.facets.geography.map((facet: { value: string }) => facet.value)).toEqual([
      "region:FR-ARA",
      "region:FR-IDF",
    ]);
    expect(JSON.stringify(body)).not.toContain("country:BE");
  });

  it("groups benefits without counting the same alumni more than once", async () => {
    await seedCurrentAlumni(4, 3);
    for (let index = 1; index <= 6; index += 1) {
      await database.db
        .prepare(
          `INSERT INTO snapshot_benefit
           (id, snapshot_id, category_id, numeric_value_scaled, scale, unit, created_at)
           VALUES (?, ?, 'benefit_remote', 2, 1, 'days_per_week', '2026-09-01T08:00:00.000Z')`,
        )
        .bind(`benefit_remote_${index}`, `snapshot_${index}`)
        .run();
    }

    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["benefit"],
        measures: ["fixed_compensation", "total_compensation"],
        period: "current",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const body = await response.json();

    expect(body.facets.benefit).toEqual([
      {
        value: "benefit_remote",
        sampleSize: 6,
        fixedCompensation: { medianEuros: 65_000, meanEuros: 65_000 },
        totalCompensation: { medianEuros: 65_000, meanEuros: 65_000 },
      },
    ]);
    expect(body.benefitInsights).toEqual([
      {
        categoryId: "benefit_remote",
        sampleSize: 6,
        averageNumeric: 2,
        medianNumeric: null,
        medianEmployerSharePercent: null,
        fullyFundedCount: null,
        medianAnnualAmountEuros: null,
      },
    ]);
  });

  it("uses the median employer share for meal vouchers", async () => {
    await seedCurrentAlumni(4, 3);
    for (const [index, share] of [4000, 6000, 6000, 8000, 10000, 10000].entries()) {
      await database.db
        .prepare(
          `INSERT INTO snapshot_benefit
           (id, snapshot_id, category_id, employer_share_basis_points, created_at)
           VALUES (?, ?, 'benefit_meal', ?, '2026-09-01T08:00:00.000Z')`,
        )
        .bind(`meal_${index + 1}`, `snapshot_${index + 1}`, share)
        .run();
    }
    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["benefit"],
        measures: ["total_compensation"],
        period: "current",
        filters: {},
      }),
    );
    const body = await response.json();
    expect(body.benefitInsights).toContainEqual({
      categoryId: "benefit_meal",
      sampleSize: 6,
      averageNumeric: null,
      medianNumeric: null,
      medianEmployerSharePercent: 70,
      fullyFundedCount: null,
      medianAnnualAmountEuros: null,
    });
  });

  it("reports the annual median profit sharing amount using euro entries only", async () => {
    await seedCurrentAlumni(4, 3);
    for (const [index, amount] of [100000, 200000, 300000, 900000].entries()) {
      await database.db
        .prepare(
          `INSERT INTO snapshot_benefit (id, snapshot_id, category_id, amount_minor, currency, created_at)
         VALUES (?, ?, 'benefit_profit', ?, 'EUR', '2026-09-01T08:00:00.000Z')`,
        )
        .bind(`profit_${index + 1}`, `snapshot_${index + 1}`, amount)
        .run();
    }
    await database.db
      .prepare(
        `INSERT INTO snapshot_benefit (id, snapshot_id, category_id, amount_minor, currency, created_at)
       VALUES ('profit_usd', 'snapshot_5', 'benefit_profit', 500000, 'USD', '2026-09-01T08:00:00.000Z')`,
      )
      .run();
    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["benefit"],
        measures: ["total_compensation"],
        period: "current",
        filters: {},
      }),
    );
    const body = await response.json();
    expect(body.benefitInsights).toContainEqual({
      categoryId: "benefit_profit",
      sampleSize: 5,
      averageNumeric: null,
      medianNumeric: null,
      medianEmployerSharePercent: null,
      fullyFundedCount: null,
      medianAnnualAmountEuros: 2500,
    });
  });

  it("uses the median number of additional leave days", async () => {
    await seedCurrentAlumni(2, 3);
    for (const [index, days] of [2, 5, 20, 30].entries()) {
      await database.db
        .prepare(
          `INSERT INTO snapshot_benefit
           (id, snapshot_id, category_id, numeric_value_scaled, scale, unit, created_at)
           VALUES (?, ?, 'benefit_leave', ?, 1, 'days_per_year', '2026-09-01T08:00:00.000Z')`,
        )
        .bind(`leave_${index + 1}`, `snapshot_${index + 1}`, days)
        .run();
    }
    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["benefit"],
        measures: ["total_compensation"],
        period: "current",
        filters: {},
      }),
    );
    const body = await response.json();
    expect(body.benefitInsights).toContainEqual({
      categoryId: "benefit_leave",
      sampleSize: 4,
      averageNumeric: null,
      medianNumeric: 12.5,
      medianEmployerSharePercent: null,
      fullyFundedCount: null,
      medianAnnualAmountEuros: null,
    });
  });

  it("returns historical estimates without exposing a suppressed current segment", async () => {
    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: [],
        measures: ["fixed_compensation", "total_compensation"],
        period: "historical",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const body = await response.json();

    expect(body).toEqual({
      mode: "historical_only",
      currentAvailable: false,
      historical: {
        estimated: true,
        sampleSize: 3,
        fixedCompensation: { medianEuros: 40_000, meanEuros: 40_000 },
        totalCompensation: { medianEuros: 40_000, meanEuros: 40_000 },
      },
      facets: {},
    });
    expect(body).not.toHaveProperty("current");
    await seedCurrentAlumni(1, 3);
    const available = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: [],
        measures: ["fixed_compensation"],
        period: "historical",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    expect(await available.json()).toMatchObject({ currentAvailable: true });
  });

  it("returns current aggregates without historical values when requested", async () => {
    await seedCurrentAlumni(1, 3);
    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: [],
        measures: ["fixed_compensation", "total_compensation"],
        period: "current",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );
    const body = await response.json();

    expect(body).toMatchObject({
      mode: "mixed_limited",
      current: { suppressed: false, sampleSize: 3 },
    });
    expect(body).not.toHaveProperty("historical");
    expect(body).not.toHaveProperty("evolution");
  });

  it("builds historical facets from groups large enough to remain confidential", async () => {
    const response = await createStatisticsHandler(dependencies())(
      statisticsRequest({
        dimensions: ["sector"],
        measures: ["fixed_compensation", "total_compensation"],
        period: "historical",
        filters: { domainCategoryIds: ["domain_software"] },
      }),
    );

    expect((await response.json()).facets).toEqual({
      sector: [
        {
          value: "sector_technology",
          sampleSize: 3,
          fixedCompensation: { medianEuros: 40_000, meanEuros: 40_000 },
          totalCompensation: { medianEuros: 40_000, meanEuros: 40_000 },
        },
      ],
    });
  });

  function dependencies() {
    return {
      db: database.db,
      sessionPepper: "session-pepper",
      now: () => new Date("2026-09-22T10:00:00.000Z"),
    };
  }

  function statisticsRequest(body: object): Request {
    return new Request("https://alumni.test/api/statistics", {
      method: "POST",
      headers: {
        cookie: `__Host-alumni_session=${session.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  async function seedCurrentAlumni(count: number, firstIndex = 1) {
    const accounts = new AccountRepository(database.db);
    for (let index = firstIndex; index < firstIndex + count; index += 1) {
      const accountId = `account_${index}`;
      await accounts.createEligible({
        id: accountId,
        email: `alumni${index}@example.org`,
        now: "2026-09-01T08:00:00.000Z",
      });
      await accounts.activate(accountId, `firebase_${index}`, "2026-09-01T08:01:00.000Z");
      await database.db
        .prepare(
          `INSERT INTO professional_activity (
             id, account_id, occupation_category_id, started_on, is_primary, created_at, updated_at
           ) VALUES (?, ?, 'occupation_backend', '2025-01-01', 1, ?, ?)`,
        )
        .bind(
          `activity_${index}`,
          accountId,
          "2026-09-01T08:00:00.000Z",
          "2026-09-01T08:00:00.000Z",
        )
        .run();
      await insertSnapshot(
        `snapshot_${index}`,
        `activity_${index}`,
        "2026-09-01",
        (30_000 + index * 10_000) * 100,
      );
    }
  }

  async function insertSnapshot(
    id: string,
    activityId: string,
    observedOn: string,
    fixedEurMinor: number,
  ) {
    await database.db
      .prepare(
        `INSERT INTO situation_snapshot (
           id, activity_id, observed_on, recorded_at, job_title, employment_relation,
           sector_category_id, employment_country_code, fixed_compensation_minor,
           compensation_currency, fixed_compensation_eur_minor,
           variable_compensation_eur_minor, total_compensation_fte_eur_minor,
           work_ratio_basis_points, source, updated_at
         ) VALUES (?, ?, ?, ?, 'Développeur backend', 'permanent', 'sector_technology',
                   'FR', ?, 'EUR', ?, 0, ?, 10000, 'alumni', ?)`,
      )
      .bind(
        id,
        activityId,
        observedOn,
        `${observedOn}T08:00:00.000Z`,
        fixedEurMinor,
        fixedEurMinor,
        fixedEurMinor,
        `${observedOn}T08:00:00.000Z`,
      )
      .run();
  }

  async function seedHistoricalReference() {
    await database.db
      .prepare(
        `INSERT INTO import_batch (
           id, source_name, source_sha256, survey_observed_on, status, source_row_count,
           imported_row_count, ignored_row_count, invalid_row_count, created_at, validated_at
         ) VALUES ('history_1', 'historique.csv', ?, '2025-01-01', 'validated', 3, 3, 0, 0, ?, ?)`,
      )
      .bind("a".repeat(64), "2026-09-01T08:00:00.000Z", "2026-09-01T08:00:00.000Z")
      .run();
    for (const [index, amount] of [30_000, 40_000, 50_000].entries()) {
      await database.db
        .prepare(
          `INSERT INTO legacy_survey_response (
             id, import_batch_id, source_row_number, observed_on, raw_salary_band,
             salary_representative_eur_minor, variable_representative_eur_minor,
             domain_category_id, occupation_category_id, sector_category_id,
             normalized_json, created_at
           ) VALUES (?, 'history_1', ?, '2025-01-01', ?, ?, 0,
                     'domain_software', 'occupation_backend', 'sector_technology', '{}', ?)`,
        )
        .bind(
          `legacy_${index + 1}`,
          index + 2,
          `${amount / 1_000}k€`,
          amount * 100,
          "2026-09-01T08:00:00.000Z",
        )
        .run();
    }
  }
});
