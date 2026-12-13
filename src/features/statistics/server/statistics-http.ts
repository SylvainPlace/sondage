import type { D1Database } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";

interface StatisticsDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
}

interface StatisticsRequest {
  dimensions: string[];
  measures: string[];
  period: string;
  filters: {
    domainCategoryIds?: string[];
    occupationCategoryIds?: string[];
    sectorCategoryIds?: string[];
    employmentCountryCodes?: string[];
    workRegionCodes?: string[];
    graduationYears?: string[];
    graduationYearBands?: string[];
    workRatioBands?: string[];
  };
}

interface CurrentRow {
  snapshot_id: string;
  account_id: string;
  activity_id: string;
  occupation_category_id: string;
  domain_category_id: string | null;
  sector_category_id: string;
  employment_country_code: string;
  work_region_code: string | null;
  graduation_year: number | null;
  work_ratio_basis_points: number;
  observed_on: string;
  confirmed_on: string | null;
  is_primary: number;
  fixed_compensation_eur_minor: number | null;
  variable_compensation_eur_minor: number | null;
  benefit_category_ids: string | null;
}

interface BenefitRow {
  snapshot_id: string;
  category_id: string;
  numeric_value_scaled: number | null;
  scale: number | null;
  employer_share_basis_points: number | null;
  amount_minor: number | null;
  currency: string | null;
}

interface HistoricalRow {
  domain_category_id: string | null;
  occupation_category_id: string | null;
  sector_category_id: string | null;
  graduation_year: number | null;
  salary_representative_eur_minor: number | null;
  variable_representative_eur_minor: number | null;
}

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
};
const DIMENSIONS = new Set([
  "domain",
  "occupation",
  "sector",
  "country",
  "geography",
  "benefit",
  "graduation_year_band",
  "work_ratio_band",
]);
const MEASURES = new Set(["fixed_compensation", "total_compensation", "evolution"]);
const PERIODS = new Set(["current", "historical", "current_and_historical"]);
const FILTERS = new Set([
  "domainCategoryIds",
  "occupationCategoryIds",
  "sectorCategoryIds",
  "employmentCountryCodes",
  "workRegionCodes",
  "graduationYears",
  "graduationYearBands",
  "workRatioBands",
]);

export function createStatisticsHandler(dependencies: StatisticsDependencies) {
  const now = dependencies.now ?? (() => new Date());

  return async function handleStatistics(request: Request): Promise<Response> {
    if (request.method !== "POST")
      return new Response(null, { status: 405, headers: PRIVATE_HEADERS });

    const token = parseCookies(request.headers.get("cookie")).get("__Host-alumni_session");
    if (!token) return json({ error: { code: "unauthorized" } }, 401);
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return json({ error: { code: "unauthorized" } }, 401);

    const body: unknown = await request.json();
    if (!isStatisticsRequest(body)) {
      return json({ error: { code: "invalid_statistics_query" } }, 422);
    }
    const currentRows = await loadCurrentRows(dependencies.db);
    const cutoff = freshnessCutoff(now());
    const latestByAccount = selectLatestByAccount(currentRows).filter((row) => {
      const freshestOn =
        row.confirmed_on && row.confirmed_on > row.observed_on ? row.confirmed_on : row.observed_on;
      return freshestOn >= cutoff && matchesCurrentFilters(row, body.filters);
    });

    const matchingHistory = (await loadHistoricalRows(dependencies.db)).filter((row) =>
      matchesHistoricalFilters(row, body.filters),
    );
    const historicalRows = matchingHistory.length >= 3 ? matchingHistory : [];
    const historicalFixed = historicalRows.flatMap((row) =>
      row.salary_representative_eur_minor === null ? [] : [row.salary_representative_eur_minor],
    );
    const historicalTotal = historicalRows.flatMap((row) =>
      row.salary_representative_eur_minor === null
        ? []
        : [row.salary_representative_eur_minor + (row.variable_representative_eur_minor ?? 0)],
    );

    if (body.period === "historical") {
      return json({
        mode: "historical_only",
        currentAvailable: latestByAccount.length >= 3,
        historical: {
          estimated: true,
          sampleSize: historicalRows.length,
          fixedCompensation: aggregate(historicalFixed),
          totalCompensation: aggregate(historicalTotal),
        },
        facets: buildHistoricalFacets(body.dimensions, historicalRows),
      });
    }

    if (latestByAccount.length < 3) {
      const response: Record<string, unknown> = {
        mode: "historical_only",
        warning: "Le segment actuel est masqué sous le seuil de trois alumni.",
        current: { suppressed: true, threshold: 3 },
        facets: {},
      };
      if (body.period === "current_and_historical") {
        response.historical = {
          estimated: true,
          sampleSize: historicalRows.length,
          fixedCompensation: aggregate(historicalFixed),
          totalCompensation: aggregate(historicalTotal),
        };
      }
      return json(response);
    }

    const currentFixed = latestByAccount.flatMap((row) =>
      row.fixed_compensation_eur_minor === null ? [] : [row.fixed_compensation_eur_minor],
    );
    const currentTotal = latestByAccount.flatMap((row) =>
      row.fixed_compensation_eur_minor === null
        ? []
        : [row.fixed_compensation_eur_minor + (row.variable_compensation_eur_minor ?? 0)],
    );
    const currentTotalAggregate = aggregate(currentTotal);
    const historicalTotalAggregate = aggregate(historicalTotal);
    const benefits = body.dimensions[0] === "benefit" ? await loadBenefitRows(dependencies.db) : [];
    const response: Record<string, unknown> = {
      mode: latestByAccount.length >= 8 ? "current_primary" : "mixed_limited",
      current: {
        suppressed: false,
        sampleSize: latestByAccount.length,
        fixedCompensation: aggregate(currentFixed),
        totalCompensation: currentTotalAggregate,
      },
      facets: buildFacets(body.dimensions, latestByAccount),
    };
    if (body.dimensions[0] === "benefit") {
      response.benefitInsights = buildBenefitInsights(latestByAccount, benefits);
    }
    if (body.period === "current_and_historical") {
      response.historical = {
        estimated: true,
        sampleSize: historicalRows.length,
        fixedCompensation: aggregate(historicalFixed),
        totalCompensation: historicalTotalAggregate,
      };
      response.evolution = {
        totalCompensationPercent: percentageChange(
          historicalTotalAggregate.meanEuros,
          currentTotalAggregate.meanEuros,
        ),
      };
    }
    if (latestByAccount.length < 8) {
      response.warning = "Échantillon actuel limité : interprétez les résultats avec prudence.";
    }
    return json(response);
  };
}

async function loadCurrentRows(db: D1Database): Promise<CurrentRow[]> {
  const result = await db
    .prepare(
      `SELECT account.id AS account_id, activity.id AS activity_id, snapshot.id AS snapshot_id,
              activity.occupation_category_id, occupation.parent_id AS domain_category_id,
              snapshot.sector_category_id, snapshot.employment_country_code,
              snapshot.work_region_code,
              profile.graduation_year, snapshot.work_ratio_basis_points,
              snapshot.observed_on, MAX(confirmation.confirmed_on) AS confirmed_on,
              activity.is_primary, snapshot.fixed_compensation_eur_minor,
              snapshot.variable_compensation_eur_minor,
              GROUP_CONCAT(DISTINCT benefit.category_id) AS benefit_category_ids
       FROM account
       INNER JOIN professional_activity AS activity ON activity.account_id = account.id
       INNER JOIN situation_snapshot AS snapshot ON snapshot.activity_id = activity.id
       INNER JOIN taxonomy_category AS occupation ON occupation.id = activity.occupation_category_id
       LEFT JOIN alumni_profile AS profile ON profile.account_id = account.id
       LEFT JOIN activity_confirmation AS confirmation ON confirmation.activity_id = activity.id
       LEFT JOIN snapshot_benefit AS benefit ON benefit.snapshot_id = snapshot.id
       WHERE account.status = 'active' AND activity.ended_on IS NULL
       GROUP BY snapshot.id
       ORDER BY account.id, activity.is_primary DESC, snapshot.observed_on DESC, snapshot.recorded_at DESC`,
    )
    .all<CurrentRow>();
  return result.results;
}

async function loadBenefitRows(db: D1Database): Promise<BenefitRow[]> {
  const result = await db
    .prepare(
      `SELECT snapshot_id, category_id, numeric_value_scaled, scale, employer_share_basis_points,
              amount_minor, currency
     FROM snapshot_benefit`,
    )
    .all<BenefitRow>();
  return result.results;
}

function buildBenefitInsights(rows: CurrentRow[], benefits: BenefitRow[]) {
  const selectedSnapshots = new Set(rows.map((row) => row.snapshot_id));
  const groups = new Map<string, Map<string, BenefitRow>>();
  for (const benefit of benefits) {
    if (!selectedSnapshots.has(benefit.snapshot_id)) continue;
    const group = groups.get(benefit.category_id) ?? new Map<string, BenefitRow>();
    group.set(benefit.snapshot_id, benefit);
    groups.set(benefit.category_id, group);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.size >= 3)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([categoryId, group]) => {
      const values = [...group.values()];
      const numeric = values.flatMap((value) =>
        value.numeric_value_scaled !== null && value.scale && value.scale > 0
          ? [value.numeric_value_scaled / value.scale]
          : [],
      );
      const fullyFunded = values.filter(
        (value) => value.employer_share_basis_points === 10000,
      ).length;
      const funding = values.flatMap((value) =>
        value.employer_share_basis_points === null ? [] : [value.employer_share_basis_points / 100],
      );
      const euroAmounts = values.flatMap((value) =>
        value.currency === "EUR" && value.amount_minor !== null ? [value.amount_minor / 100] : [],
      );
      return {
        categoryId,
        sampleSize: group.size,
        averageNumeric:
          categoryId === "benefit_remote" && numeric.length >= 3
            ? Math.round((numeric.reduce((sum, value) => sum + value, 0) / numeric.length) * 10) /
              10
            : null,
        medianNumeric:
          categoryId === "benefit_leave" && numeric.length >= 3 ? median(numeric) : null,
        medianEmployerSharePercent: funding.length >= 3 ? median(funding) : null,
        fullyFundedCount: fullyFunded >= 3 ? fullyFunded : null,
        medianAnnualAmountEuros:
          categoryId === "benefit_profit" && euroAmounts.length >= 3 ? median(euroAmounts) : null,
      };
    });
}

function median(values: number[]): number {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

async function loadHistoricalRows(db: D1Database): Promise<HistoricalRow[]> {
  const result = await db
    .prepare(
      `SELECT response.domain_category_id, response.occupation_category_id,
              response.sector_category_id, response.graduation_year,
              response.salary_representative_eur_minor,
              response.variable_representative_eur_minor
       FROM legacy_survey_response AS response
       INNER JOIN import_batch AS batch ON batch.id = response.import_batch_id
       WHERE batch.status = 'validated'`,
    )
    .all<HistoricalRow>();
  return result.results;
}

function isStatisticsRequest(value: unknown): value is StatisticsRequest {
  if (!isObject(value) || !Array.isArray(value.dimensions) || !Array.isArray(value.measures))
    return false;
  if (
    value.dimensions.length > 1 ||
    !value.dimensions.every((item) => typeof item === "string" && DIMENSIONS.has(item))
  )
    return false;
  if (
    value.measures.length === 0 ||
    !value.measures.every((item) => typeof item === "string" && MEASURES.has(item))
  )
    return false;
  if (typeof value.period !== "string" || !PERIODS.has(value.period) || !isObject(value.filters))
    return false;
  return Object.entries(value.filters).every(
    ([key, items]) =>
      FILTERS.has(key) &&
      Array.isArray(items) &&
      items.length > 0 &&
      items.every((item) => typeof item === "string"),
  );
}

function matchesCurrentFilters(row: CurrentRow, filters: StatisticsRequest["filters"]): boolean {
  return (
    matches(filters.domainCategoryIds, row.domain_category_id) &&
    matches(filters.occupationCategoryIds, row.occupation_category_id) &&
    matches(filters.sectorCategoryIds, row.sector_category_id) &&
    matches(filters.employmentCountryCodes, row.employment_country_code) &&
    matches(filters.workRegionCodes, row.work_region_code) &&
    matches(filters.graduationYears, row.graduation_year?.toString() ?? null) &&
    matches(filters.graduationYearBands, graduationYearBand(row.graduation_year)) &&
    matches(filters.workRatioBands, workRatioBand(row.work_ratio_basis_points))
  );
}

function matchesHistoricalFilters(
  row: HistoricalRow,
  filters: StatisticsRequest["filters"],
): boolean {
  return (
    matches(filters.domainCategoryIds, row.domain_category_id) &&
    matches(filters.occupationCategoryIds, row.occupation_category_id) &&
    matches(filters.sectorCategoryIds, row.sector_category_id) &&
    filters.employmentCountryCodes === undefined &&
    filters.workRegionCodes === undefined &&
    matches(filters.graduationYears, row.graduation_year?.toString() ?? null) &&
    matches(filters.graduationYearBands, graduationYearBand(row.graduation_year)) &&
    filters.workRatioBands === undefined
  );
}

function matches(accepted: string[] | undefined, value: string | null): boolean {
  return accepted === undefined || accepted.includes(value ?? "");
}

function graduationYearBand(year: number | null): string | null {
  if (year === null) return null;
  if (year < 2000) return "before_2000";
  if (year < 2010) return "2000_2009";
  if (year < 2020) return "2010_2019";
  return "2020_plus";
}

function workRatioBand(basisPoints: number): string {
  if (basisPoints < 5000) return "under_50";
  if (basisPoints < 8000) return "50_79";
  if (basisPoints < 10000) return "80_99";
  return "full_time";
}

function buildFacets(dimensions: string[], rows: CurrentRow[]): Record<string, unknown> {
  const dimension = dimensions[0];
  if (!dimension) return {};
  const groups = new Map<string, CurrentRow[]>();
  for (const row of rows) {
    for (const value of dimensionValues(dimension, row)) {
      const group = groups.get(value) ?? [];
      group.push(row);
      groups.set(value, group);
    }
  }
  const visible = [...groups.entries()]
    .filter(([, group]) => group.length >= 3)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([value, group]) => {
      const fixed = group.flatMap((row) =>
        row.fixed_compensation_eur_minor === null ? [] : [row.fixed_compensation_eur_minor],
      );
      const total = group.flatMap((row) =>
        row.fixed_compensation_eur_minor === null
          ? []
          : [row.fixed_compensation_eur_minor + (row.variable_compensation_eur_minor ?? 0)],
      );
      return {
        value,
        sampleSize: group.length,
        fixedCompensation: aggregate(fixed),
        totalCompensation: aggregate(total),
      };
    });
  return { [dimension]: visible };
}

function buildHistoricalFacets(
  dimensions: string[],
  rows: HistoricalRow[],
): Record<string, unknown> {
  const dimension = dimensions[0];
  if (!dimension) return {};
  const groups = new Map<string, HistoricalRow[]>();
  for (const row of rows) {
    const value = historicalDimensionValue(dimension, row);
    if (value === null) continue;
    const group = groups.get(value) ?? [];
    group.push(row);
    groups.set(value, group);
  }
  return {
    [dimension]: [...groups.entries()]
      .filter(([, group]) => group.length >= 3)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([value, group]) => {
        const fixed = group.flatMap((row) =>
          row.salary_representative_eur_minor === null ? [] : [row.salary_representative_eur_minor],
        );
        const total = group.flatMap((row) =>
          row.salary_representative_eur_minor === null
            ? []
            : [row.salary_representative_eur_minor + (row.variable_representative_eur_minor ?? 0)],
        );
        return {
          value,
          sampleSize: group.length,
          fixedCompensation: aggregate(fixed),
          totalCompensation: aggregate(total),
        };
      }),
  };
}

function historicalDimensionValue(dimension: string, row: HistoricalRow): string | null {
  if (dimension === "domain") return row.domain_category_id;
  if (dimension === "occupation") return row.occupation_category_id;
  if (dimension === "sector") return row.sector_category_id;
  if (dimension === "graduation_year_band") return graduationYearBand(row.graduation_year);
  return null;
}

function dimensionValues(dimension: string, row: CurrentRow): string[] {
  if (dimension === "domain") return row.domain_category_id ? [row.domain_category_id] : [];
  if (dimension === "occupation") return [row.occupation_category_id];
  if (dimension === "sector") return [row.sector_category_id];
  if (dimension === "country") return [row.employment_country_code];
  if (dimension === "geography") {
    return [
      row.employment_country_code === "FR" && row.work_region_code
        ? `region:${row.work_region_code}`
        : `country:${row.employment_country_code}`,
    ];
  }
  if (dimension === "benefit") return row.benefit_category_ids?.split(",").filter(Boolean) ?? [];
  if (dimension === "graduation_year_band") {
    const band = graduationYearBand(row.graduation_year);
    return band ? [band] : [];
  }
  if (dimension === "work_ratio_band") return [workRatioBand(row.work_ratio_basis_points)];
  return [];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function selectLatestByAccount(rows: CurrentRow[]): CurrentRow[] {
  const selected = new Map<string, CurrentRow>();
  for (const row of rows) {
    if (!selected.has(row.account_id)) selected.set(row.account_id, row);
  }
  return [...selected.values()];
}

function freshnessCutoff(now: Date): string {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 36);
  return cutoff.toISOString().slice(0, 10);
}

function aggregate(valuesMinor: number[]) {
  if (valuesMinor.length < 3) return { medianEuros: null, meanEuros: null };
  const values = valuesMinor.toSorted((left, right) => left - right);
  const middle = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 0 ? (values[middle - 1]! + values[middle]!) / 2 : values[middle]!;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  return { medianEuros: roundEuros(median), meanEuros: roundEuros(mean) };
}

function roundEuros(amountMinor: number): number {
  return Math.round(amountMinor / 50_000) * 500;
}

function percentageChange(from: number | null, to: number | null): number | null {
  if (from === null || to === null || from === 0) return null;
  return Math.round(((to - from) / from) * 100);
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of header?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator >= 0)
      cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: PRIVATE_HEADERS });
}
