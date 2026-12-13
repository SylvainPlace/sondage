// @vitest-environment node

import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";

import { importLegacySurvey } from "./legacy-survey-import";

describe("import du sondage historique", () => {
  let database: D1TestDatabase;
  let source: string;

  beforeEach(async () => {
    database = await createD1TestDatabase();
    source = await readFile(
      path.join(process.cwd(), "src/features/imports/server/fixtures/legacy-survey.csv"),
      "utf8",
    );
  });

  afterEach(async () => database.dispose());

  it("accepts all three variable bands used by the archived form", async () => {
    const header = source.split("\n")[0];
    const rows = ["Aucune", "Moins de 2k€", "Plus de 10k€"].map((band, i) =>
      [2020 + i, "", "", "", "", "", "", "45–50k€", band, "", ""].join(";"),
    );
    const report = await importLegacySurvey({
      db: database.db,
      sourceName: "archive",
      surveyObservedOn: "2026-11-15",
      source: [header, ...rows].join("\n"),
    });
    expect(report.imported).toBe(3);
    const result = await database.db
      .prepare(
        "SELECT variable_representative_eur_minor AS amount FROM legacy_survey_response ORDER BY source_row_number",
      )
      .all<{ amount: number }>();
    expect(result.results.map((r) => r.amount)).toEqual([0, 100000, 1100000]);
  });

  it("creates a verifiable anonymous batch and reports imported, ignored and invalid rows", async () => {
    const report = await importLegacySurvey({
      db: database.db,
      sourceName: "Réponses au formulaire 1 — export 2026-09-01.csv",
      surveyObservedOn: "2026-09-01",
      source,
      now: new Date("2026-09-21T10:00:00.000Z"),
      createBatchId: () => "import_legacy_1",
      createResponseId: (rowNumber) => `legacy_${rowNumber}`,
      reference: {
        rowCount: 2,
        salaryBands: { "45-50k€": 1, "Moins de 30k€": 1 },
        representativeSalaryMeanEuros: 37_500,
      },
    });

    expect(report).toMatchObject({
      batchId: "import_legacy_1",
      sourceName: "Réponses au formulaire 1 — export 2026-09-01.csv",
      surveyObservedOn: "2026-09-01",
      sourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      sourceRows: 4,
      imported: 2,
      ignored: 1,
      invalid: 1,
      issues: [
        { rowNumber: 4, outcome: "invalid", reason: "invalid_salary_band" },
        { rowNumber: 5, outcome: "ignored", reason: "duplicate_row" },
      ],
      comparison: {
        matchesReference: true,
        actual: {
          rowCount: 2,
          salaryBands: { "45-50k€": 1, "Moins de 30k€": 1 },
          representativeSalaryMeanEuros: 37_500,
        },
      },
    });

    const rows = await database.db
      .prepare(
        `SELECT source_row_number, raw_sector, raw_job, raw_salary_band,
                salary_representative_eur_minor, sector_category_id,
                occupation_category_id, normalized_json
         FROM legacy_survey_response ORDER BY source_row_number`,
      )
      .all<Record<string, unknown>>();
    expect(rows.results).toEqual([
      expect.objectContaining({
        source_row_number: 2,
        raw_sector: "Hôpital",
        raw_job: "Data Analyst",
        raw_salary_band: "45-50k€",
        salary_representative_eur_minor: 4_750_000,
        sector_category_id: "sector_health_hospital",
        occupation_category_id: "occupation_data_analyst",
      }),
      expect.objectContaining({
        source_row_number: 3,
        raw_sector: "Secteur lunaire",
        raw_job: "Métier cosmique",
        raw_salary_band: "Moins de 30k€",
        salary_representative_eur_minor: 2_750_000,
        sector_category_id: null,
        occupation_category_id: null,
      }),
    ]);
    expect(rows.results.every((row) => !("account_id" in row))).toBe(true);
    expect(JSON.parse(String(rows.results[0]?.normalized_json))).toMatchObject({
      benefitCategoryIds: ["benefit_meal"],
      normalizationVersion: "legacy-v1",
    });
  });

  it("returns the original report without duplicating responses for the same SHA-256", async () => {
    const input = {
      db: database.db,
      sourceName: "historique.csv",
      surveyObservedOn: "2026-09-01",
      source,
      now: new Date("2026-09-21T10:00:00.000Z"),
      createBatchId: () => "import_original",
      createResponseId: (rowNumber: number) => `legacy_original_${rowNumber}`,
    };

    const first = await importLegacySurvey(input);
    const repeated = await importLegacySurvey({
      ...input,
      createBatchId: () => "import_duplicate",
      createResponseId: (rowNumber) => `legacy_duplicate_${rowNumber}`,
    });
    const counts = await Promise.all([
      database.db.prepare("SELECT COUNT(*) AS count FROM import_batch").first<{ count: number }>(),
      database.db
        .prepare("SELECT COUNT(*) AS count FROM legacy_survey_response")
        .first<{ count: number }>(),
    ]);

    expect(repeated).toMatchObject({
      batchId: first.batchId,
      sourceSha256: first.sourceSha256,
      repeated: true,
      imported: 2,
    });
    expect(counts.map((result) => result?.count)).toEqual([1, 2]);
    await expect(
      database.db
        .prepare("SELECT status, validated_at FROM import_batch WHERE id = 'import_original'")
        .first(),
    ).resolves.toEqual({ status: "prepared", validated_at: null });
  });

  it("rejects batch validation when reference distributions do not match", async () => {
    const report = await importLegacySurvey({
      db: database.db,
      sourceName: "historique-a-verifier.csv",
      surveyObservedOn: "2026-09-01",
      source,
      createBatchId: () => "import_mismatch",
      reference: {
        rowCount: 3,
        salaryBands: { "45-50k€": 3 },
        representativeSalaryMeanEuros: 47_500,
      },
    });
    const batch = await database.db
      .prepare("SELECT status, validated_at FROM import_batch WHERE id = 'import_mismatch'")
      .first<{ status: string; validated_at: string | null }>();

    expect(report.comparison.matchesReference).toBe(false);
    expect(batch).toEqual({ status: "rejected", validated_at: null });
  });
});
