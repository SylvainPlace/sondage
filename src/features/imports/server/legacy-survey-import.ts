import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

interface LegacySurveyReference {
  rowCount: number;
  salaryBands: Record<string, number>;
  representativeSalaryMeanEuros: number;
}

interface LegacySurveyImportInput {
  db: D1Database;
  sourceName: string;
  surveyObservedOn: string;
  source: string;
  now?: Date;
  createBatchId?: () => string;
  createResponseId?: (rowNumber: number) => string;
  reference?: LegacySurveyReference;
}

interface ImportIssue {
  rowNumber: number;
  outcome: "ignored" | "invalid";
  reason: string;
}

interface TaxonomyRow {
  id: string;
  kind: "domain" | "occupation" | "sector" | "benefit";
  parent_id: string | null;
  code: string;
  label: string;
}

interface AliasRow {
  category_id: string;
  kind: TaxonomyRow["kind"];
  normalized_value: string;
}

interface ParsedLegacyRow {
  raw: LegacyRawRow;
  graduationYear: number | null;
  salaryMinor: number;
  variableMinor: number | null;
  domainCategoryId: string | null;
  occupationCategoryId: string | null;
  sectorCategoryId: string | null;
  normalized: Record<string, unknown>;
}

type LegacyRawRow = Record<keyof typeof HEADERS, string>;

export interface LegacySurveyImportReport {
  batchId: string;
  sourceName: string;
  surveyObservedOn: string;
  sourceSha256: string;
  sourceRows: number;
  imported: number;
  ignored: number;
  invalid: number;
  issues: ImportIssue[];
  warnings: Array<{ rowNumber: number; field: string; rawValue: string }>;
  representativeValues: {
    method: string;
    salaryBands: Record<string, number>;
  };
  comparison: {
    matchesReference: boolean | null;
    expected: LegacySurveyReference | null;
    actual: LegacySurveyReference;
  };
  repeated?: boolean;
}

const HEADERS = {
  graduationYear: "Année de diplôme",
  gender: "Sexe",
  location: "Département actuel de travail",
  sector: "Secteur d’activité",
  organizationType: "Type de structure",
  job: "Poste actuel",
  experience: "Nombre d’années d’expérience (depuis le diplôme)",
  salary: "Salaire brut annuel actuel (hors primes)",
  variable: "Primes / variable annuel",
  benefits: "Avantages particuliers (optionnel)",
  advice: "Un conseil, un retour d’expérience, une anecdote ? (facultatif)",
} as const;

/**
 * Representative values are midpoint estimates in annual euros. Open-ended
 * bands use the documented launch assumptions 27.5 k€ and 110 k€.
 */
export const LEGACY_SALARY_REPRESENTATIVES_EUROS: Readonly<Record<string, number>> = {
  "Moins de 30k€": 27_500,
  "30-35k€": 32_500,
  "35-40k€": 37_500,
  "40-45k€": 42_500,
  "45-50k€": 47_500,
  "50-60k€": 55_000,
  "60-70k€": 65_000,
  "70-80k€": 75_000,
  "80-90k€": 85_000,
  "90-100k€": 95_000,
  "Plus de 100k€": 110_000,
};

export async function importLegacySurvey(
  input: LegacySurveyImportInput,
): Promise<LegacySurveyImportReport> {
  const now = input.now ?? new Date();
  const createBatchId = input.createBatchId ?? (() => `import_${crypto.randomUUID()}`);
  const createResponseId =
    input.createResponseId ?? ((rowNumber: number) => `legacy_${rowNumber}_${crypto.randomUUID()}`);
  const sourceSha256 = await sha256(input.source);
  const existing = await input.db
    .prepare("SELECT report_json FROM import_batch WHERE source_sha256 = ?")
    .bind(sourceSha256)
    .first<{ report_json: string | null }>();
  if (existing?.report_json) {
    return { ...(JSON.parse(existing.report_json) as LegacySurveyImportReport), repeated: true };
  }

  const records = parseDelimitedFile(input.source);
  if (records.length === 0) throw new Error("Historical survey source has no header row.");
  const [headers = [], ...rows] = records;
  const headerIndexes = requiredHeaderIndexes(headers);
  const taxonomy = await loadTaxonomy(input.db);
  const batchId = createBatchId();
  const issues: ImportIssue[] = [];
  const warnings: LegacySurveyImportReport["warnings"] = [];
  const seenRows = new Set<string>();
  const accepted: Array<{ rowNumber: number; row: ParsedLegacyRow }> = [];

  for (const [index, values] of rows.entries()) {
    const rowNumber = index + 2;
    const raw = Object.fromEntries(
      Object.entries(headerIndexes).map(([key, columnIndex]) => [
        key,
        values[columnIndex]?.trim() ?? "",
      ]),
    ) as LegacyRawRow;
    if (Object.values(raw).every((value) => value === "")) {
      issues.push({ rowNumber, outcome: "ignored", reason: "empty_row" });
      continue;
    }
    const fingerprint = JSON.stringify(raw);
    if (seenRows.has(fingerprint)) {
      issues.push({ rowNumber, outcome: "ignored", reason: "duplicate_row" });
      continue;
    }
    seenRows.add(fingerprint);

    const salaryEuros = representativeForSalaryBand(raw.salary);
    if (salaryEuros === null) {
      issues.push({ rowNumber, outcome: "invalid", reason: "invalid_salary_band" });
      continue;
    }
    const variableEuros = representativeForVariableBand(raw.variable);
    if (raw.variable && variableEuros === null) {
      issues.push({ rowNumber, outcome: "invalid", reason: "invalid_variable_band" });
      continue;
    }
    const occupation = resolveTaxonomy(raw.job, "occupation", taxonomy);
    const sector = resolveTaxonomy(raw.sector, "sector", taxonomy);
    if (raw.job && !occupation) warnings.push({ rowNumber, field: "job", rawValue: raw.job });
    if (raw.sector && !sector) warnings.push({ rowNumber, field: "sector", rawValue: raw.sector });
    const graduationYear = parseGraduationYear(raw.graduationYear);
    const experienceYears = parseExperience(raw.experience);
    const benefits = resolveBenefits(raw.benefits, taxonomy);
    accepted.push({
      rowNumber,
      row: {
        raw,
        graduationYear,
        salaryMinor: salaryEuros * 100,
        variableMinor: variableEuros === null ? null : variableEuros * 100,
        domainCategoryId: occupation?.parent_id ?? null,
        occupationCategoryId: occupation?.id ?? null,
        sectorCategoryId: sector?.id ?? null,
        normalized: {
          experienceYears,
          location: raw.location ? normalizeText(raw.location) : null,
          organizationType: raw.organizationType ? normalizeText(raw.organizationType) : null,
          benefitCategoryIds: benefits,
          normalizationVersion: "legacy-v1",
        },
      },
    });
  }

  const actual = legacyAggregate(accepted.map(({ row }) => row));
  const matchesReference = input.reference ? referencesMatch(actual, input.reference) : null;
  const report: LegacySurveyImportReport = {
    batchId,
    sourceName: input.sourceName,
    surveyObservedOn: input.surveyObservedOn,
    sourceSha256,
    sourceRows: rows.length,
    imported: accepted.length,
    ignored: issues.filter((issue) => issue.outcome === "ignored").length,
    invalid: issues.filter((issue) => issue.outcome === "invalid").length,
    issues,
    warnings,
    representativeValues: {
      method: "midpoint_eur_v1; open bands: <30k=27.5k, >100k=110k; variable: <2k=1k, >10k=11k",
      salaryBands: { ...LEGACY_SALARY_REPRESENTATIVES_EUROS },
    },
    comparison: { matchesReference, expected: input.reference ?? null, actual },
  };
  const occurredAt = now.toISOString();
  const statements: D1PreparedStatement[] = [
    input.db
      .prepare(
        `INSERT INTO import_batch (
           id, source_name, source_sha256, survey_observed_on, status,
           source_row_count, imported_row_count, ignored_row_count, invalid_row_count,
           report_json, created_at, validated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        batchId,
        input.sourceName,
        sourceSha256,
        input.surveyObservedOn,
        matchesReference === null ? "prepared" : matchesReference ? "validated" : "rejected",
        rows.length,
        report.imported,
        report.ignored,
        report.invalid,
        JSON.stringify(report),
        occurredAt,
        matchesReference === true ? occurredAt : null,
      ),
    ...accepted.map(({ rowNumber, row }) =>
      legacyInsert(
        input.db,
        batchId,
        rowNumber,
        row,
        input.surveyObservedOn,
        occurredAt,
        createResponseId,
      ),
    ),
  ];
  await input.db.batch(statements);
  return report;
}

function legacyInsert(
  db: D1Database,
  batchId: string,
  rowNumber: number,
  row: ParsedLegacyRow,
  observedOn: string,
  createdAt: string,
  createResponseId: (rowNumber: number) => string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO legacy_survey_response (
         id, import_batch_id, source_row_number, observed_on, graduation_year,
         raw_gender, raw_location, raw_sector, raw_organization_type, raw_job,
         raw_experience, raw_salary_band, salary_representative_eur_minor,
         raw_variable_band, variable_representative_eur_minor, raw_benefits, raw_advice,
         domain_category_id, occupation_category_id, sector_category_id, normalized_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      createResponseId(rowNumber),
      batchId,
      rowNumber,
      observedOn,
      row.graduationYear,
      row.raw.gender || null,
      row.raw.location || null,
      row.raw.sector || null,
      row.raw.organizationType || null,
      row.raw.job || null,
      row.raw.experience || null,
      row.raw.salary || null,
      row.salaryMinor,
      row.raw.variable || null,
      row.variableMinor,
      row.raw.benefits || null,
      row.raw.advice || null,
      row.domainCategoryId,
      row.occupationCategoryId,
      row.sectorCategoryId,
      JSON.stringify(row.normalized),
      createdAt,
    );
}

function requiredHeaderIndexes(headers: string[]): Record<keyof typeof HEADERS, number> {
  return Object.fromEntries(
    Object.entries(HEADERS).map(([key, expected]) => {
      const index = headers.findIndex(
        (header) => header.trim() === expected || header.includes(expected),
      );
      if (index < 0) throw new Error(`Historical survey header is missing: ${expected}`);
      return [key, index];
    }),
  ) as Record<keyof typeof HEADERS, number>;
}

function parseDelimitedFile(source: string): string[][] {
  const firstLine = source.split(/\r?\n/u, 1)[0] ?? "";
  const delimiter = firstLine.split(";").length > firstLine.split(",").length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (character === '"') {
      if (quoted && next === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && character === delimiter) {
      row.push(field);
      field = "";
    } else if (!quoted && (character === "\n" || character === "\r")) {
      if (character === "\r" && next === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function loadTaxonomy(db: D1Database) {
  const [categories, aliases] = await Promise.all([
    db
      .prepare("SELECT id, kind, parent_id, code, label FROM taxonomy_category WHERE active = 1")
      .all<TaxonomyRow>(),
    db.prepare("SELECT category_id, kind, normalized_value FROM taxonomy_alias").all<AliasRow>(),
  ]);
  return { categories: categories.results, aliases: aliases.results };
}

function resolveTaxonomy(
  rawValue: string,
  kind: TaxonomyRow["kind"],
  taxonomy: Awaited<ReturnType<typeof loadTaxonomy>>,
): TaxonomyRow | null {
  if (!rawValue) return null;
  const normalized = normalizeText(rawValue);
  const direct = taxonomy.categories.find(
    (category) =>
      category.kind === kind &&
      (normalizeText(category.label) === normalized || normalizeText(category.code) === normalized),
  );
  if (direct) return direct;
  const alias = taxonomy.aliases.find(
    (candidate) => candidate.kind === kind && candidate.normalized_value === normalized,
  );
  return alias
    ? (taxonomy.categories.find((category) => category.id === alias.category_id) ?? null)
    : null;
}

function resolveBenefits(
  rawValue: string,
  taxonomy: Awaited<ReturnType<typeof loadTaxonomy>>,
): string[] {
  if (!rawValue) return [];
  return rawValue
    .split(/[,;+]/u)
    .map((value) => resolveTaxonomy(value.trim(), "benefit", taxonomy)?.id)
    .filter((value): value is string => Boolean(value));
}

function representativeForSalaryBand(rawValue: string): number | null {
  const normalized = normalizeBand(rawValue);
  const match = Object.entries(LEGACY_SALARY_REPRESENTATIVES_EUROS).find(
    ([label]) => normalizeBand(label) === normalized,
  );
  return match?.[1] ?? null;
}

function representativeForVariableBand(rawValue: string): number | null {
  if (!rawValue) return null;
  const normalized = normalizeBand(rawValue);
  if (/^(0|aucun|aucune)$/iu.test(normalized)) return 0;
  if (normalized === "Moins de 2k€") return 1000;
  if (normalized === "Plus de 10k€") return 11000;
  const range = normalized.match(/(\d+)[-–](\d+)k/u);
  if (range?.[1] && range[2]) return ((Number(range[1]) + Number(range[2])) * 1_000) / 2;
  const exact = normalized.match(/^(\d+)(k)?(?:€)?$/u);
  if (exact?.[1]) return Number(exact[1]) * (exact[2] ? 1_000 : 1);
  return null;
}

function parseGraduationYear(rawValue: string): number | null {
  const value = Number(rawValue);
  return Number.isInteger(value) && value >= 1950 && value <= 2200 ? value : null;
}

function parseExperience(rawValue: string): number | null {
  if (!rawValue) return null;
  const range = rawValue.match(/(\d+)\s*[-–]\s*(\d+)/u);
  if (range?.[1] && range[2]) return Math.ceil((Number(range[1]) + Number(range[2])) / 2);
  const value = Number.parseInt(rawValue, 10);
  return Number.isFinite(value) ? value : null;
}

function legacyAggregate(rows: ParsedLegacyRow[]): LegacySurveyReference {
  const salaryBands = rows.reduce<Record<string, number>>((counts, row) => {
    counts[row.raw.salary] = (counts[row.raw.salary] ?? 0) + 1;
    return counts;
  }, {});
  const meanEuros =
    rows.length === 0
      ? 0
      : Math.round(rows.reduce((total, row) => total + row.salaryMinor / 100, 0) / rows.length);
  return {
    rowCount: rows.length,
    salaryBands,
    representativeSalaryMeanEuros: meanEuros,
  };
}

function referencesMatch(actual: LegacySurveyReference, expected: LegacySurveyReference): boolean {
  return (
    actual.rowCount === expected.rowCount &&
    actual.representativeSalaryMeanEuros === expected.representativeSalaryMeanEuros &&
    JSON.stringify(sortedRecord(actual.salaryBands)) ===
      JSON.stringify(sortedRecord(expected.salaryBands))
  );
}

function sortedRecord(value: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function normalizeBand(value: string): string {
  return value
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[–—]/gu, "-");
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("fr")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
