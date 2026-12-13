import type { D1Database } from "@cloudflare/workers-types";

import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import { deriveActivityFreshness } from "@/features/activities/freshness";
import { createStatisticsHandler } from "@/features/statistics/server/statistics-http";

interface CockpitDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
}

interface ProfileRow {
  display_name: string | null;
  graduation_year: number | null;
  specialty: string | null;
}

interface ActivitySnapshotRow {
  activity_id: string;
  snapshot_id: string;
  employer_name: string | null;
  occupation_id: string;
  occupation_label: string;
  domain_id: string;
  domain_label: string;
  sector_id: string;
  sector_label: string;
  job_title: string;
  employment_country_code: string;
  work_region_code: string | null;
  observed_on: string;
  fixed_compensation_eur_minor: number | null;
  variable_compensation_eur_minor: number | null;
  work_ratio_basis_points: number;
  work_mode: string | null;
}

interface ConfirmationRow {
  confirmed_on: string;
}

interface StatisticsBody {
  current?: {
    suppressed: boolean;
    sampleSize?: number;
    totalCompensation?: { medianEuros: number | null; meanEuros: number | null };
  };
  evolution?: { totalCompensationPercent: number | null };
  benefitInsights?: Array<{
    categoryId: string;
    sampleSize: number;
    averageNumeric: number | null;
    medianNumeric: number | null;
  }>;
}

interface OwnBenefitRow {
  category_id: string;
  numeric_value_scaled: number | null;
  scale: number | null;
}

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", Vary: "Cookie" };

export function createCockpitHandler(dependencies: CockpitDependencies) {
  const now = dependencies.now ?? (() => new Date());

  return async function handleCockpit(request: Request): Promise<Response> {
    if (request.method !== "GET")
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

    const [profile, snapshots, confirmation] = await Promise.all([
      dependencies.db
        .prepare(
          "SELECT display_name, graduation_year, specialty FROM alumni_profile WHERE account_id = ?",
        )
        .bind(session.accountId)
        .first<ProfileRow>(),
      loadPrimarySnapshots(dependencies.db, session.accountId),
      dependencies.db
        .prepare(
          `SELECT confirmation.confirmed_on FROM activity_confirmation AS confirmation
         INNER JOIN professional_activity AS activity ON activity.id = confirmation.activity_id
         WHERE activity.account_id = ? AND activity.is_primary = 1 AND activity.ended_on IS NULL
         ORDER BY confirmation.confirmed_on DESC, confirmation.recorded_at DESC LIMIT 1`,
        )
        .bind(session.accountId)
        .first<ConfirmationRow>(),
    ]);

    const current = snapshots[0] ?? null;
    const previous = snapshots[1] ?? null;
    const missingFields = profileMissingFields(profile, current);
    if (!current) {
      return json({
        profile: profilePayload(profile, missingFields),
        primaryActivity: null,
        change: null,
        comparison: null,
        trends: null,
        missingFields,
      });
    }

    const stats = await loadComparableStatistics(dependencies, request, current, profile, now);
    const totalMinor =
      current.fixed_compensation_eur_minor === null
        ? null
        : current.fixed_compensation_eur_minor + (current.variable_compensation_eur_minor ?? 0);
    const previousTotalMinor = previous
      ? previous.fixed_compensation_eur_minor === null
        ? null
        : previous.fixed_compensation_eur_minor + (previous.variable_compensation_eur_minor ?? 0)
      : null;
    return json({
      profile: profilePayload(profile, missingFields),
      primaryActivity: {
        id: current.activity_id,
        jobTitle: current.job_title,
        employerName: current.employer_name,
        occupation: { id: current.occupation_id, label: current.occupation_label },
        domain: { id: current.domain_id, label: current.domain_label },
        sector: { id: current.sector_id, label: current.sector_label },
        employmentCountryCode: current.employment_country_code,
        freshness: deriveActivityFreshness({
          isOpen: true,
          asOf: now().toISOString().slice(0, 10),
          snapshots: [{ observedOn: current.observed_on }],
          confirmations: confirmation ? [{ confirmedOn: confirmation.confirmed_on }] : [],
        }),
        lastConfirmedOn: confirmation?.confirmed_on ?? null,
        snapshot: {
          observedOn: current.observed_on,
          fixedCompensationEuros:
            current.fixed_compensation_eur_minor === null
              ? null
              : current.fixed_compensation_eur_minor / 100,
          totalCompensationEuros: totalMinor === null ? null : totalMinor / 100,
          workRatioPercent: current.work_ratio_basis_points / 100,
        },
      },
      change:
        previous &&
        previousTotalMinor !== null &&
        totalMinor !== null &&
        previous.fixed_compensation_eur_minor !== null &&
        current.fixed_compensation_eur_minor !== null
          ? {
              previousObservedOn: previous.observed_on,
              fixedCompensationDeltaEuros:
                (current.fixed_compensation_eur_minor - previous.fixed_compensation_eur_minor) /
                100,
              totalCompensationDeltaEuros: (totalMinor - previousTotalMinor) / 100,
              jobTitleChanged: current.job_title !== previous.job_title,
            }
          : null,
      comparison: stats.comparison,
      trends: stats.trends,
      missingFields,
    });
  };
}

async function loadPrimarySnapshots(
  db: D1Database,
  accountId: string,
): Promise<ActivitySnapshotRow[]> {
  const result = await db
    .prepare(
      `SELECT activity.id AS activity_id, snapshot.id AS snapshot_id, activity.employer_name,
            occupation.id AS occupation_id, occupation.label AS occupation_label,
            domain.id AS domain_id, domain.label AS domain_label,
            sector.id AS sector_id, sector.label AS sector_label,
            snapshot.job_title, snapshot.employment_country_code, snapshot.work_region_code,
            snapshot.observed_on,
            snapshot.fixed_compensation_eur_minor, snapshot.variable_compensation_eur_minor,
            snapshot.work_ratio_basis_points, snapshot.work_mode
     FROM professional_activity AS activity
     INNER JOIN taxonomy_category AS occupation ON occupation.id = activity.occupation_category_id
     INNER JOIN taxonomy_category AS domain ON domain.id = occupation.parent_id
     INNER JOIN situation_snapshot AS snapshot ON snapshot.activity_id = activity.id
     INNER JOIN taxonomy_category AS sector ON sector.id = snapshot.sector_category_id
     WHERE activity.account_id = ? AND activity.is_primary = 1 AND activity.ended_on IS NULL
     ORDER BY snapshot.observed_on DESC, snapshot.recorded_at DESC LIMIT 2`,
    )
    .bind(accountId)
    .all<ActivitySnapshotRow>();
  return result.results;
}

async function loadComparableStatistics(
  dependencies: CockpitDependencies,
  originalRequest: Request,
  current: ActivitySnapshotRow,
  profile: ProfileRow | null,
  now: () => Date,
) {
  const handler = createStatisticsHandler({ ...dependencies, now });
  const query = async (filters: Record<string, string[]>, benefit = false) => {
    const response = await handler(
      new Request(new URL("/api/statistics", originalRequest.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: originalRequest.headers.get("cookie") ?? "",
        },
        body: JSON.stringify({
          dimensions: benefit ? ["benefit"] : [],
          measures: ["total_compensation", "evolution"],
          period: "current_and_historical",
          filters,
        }),
      }),
    );
    return (await response.json()) as StatisticsBody;
  };
  const baseCriteria = [
    "Même métier",
    countryLabel(current.employment_country_code),
    workRatioLabel(current.work_ratio_basis_points),
  ];
  const baseFilters: Record<string, string[]> = {
    occupationCategoryIds: [current.occupation_id],
    employmentCountryCodes: [current.employment_country_code],
    workRatioBands: [workRatioBand(current.work_ratio_basis_points)],
  };
  const promotion = profile?.graduation_year ? graduationYearBand(profile.graduation_year) : null;
  const candidates: Array<{ criteria: string[]; filters: Record<string, string[]> }> = [];
  if (current.employment_country_code === "FR" && current.work_region_code && promotion) {
    candidates.push({
      criteria: [
        "Même métier",
        regionLabel(current.work_region_code),
        "Même période de diplôme",
        workRatioLabel(current.work_ratio_basis_points),
      ],
      filters: {
        ...baseFilters,
        workRegionCodes: [current.work_region_code],
        graduationYearBands: [promotion],
      },
    });
  }
  if (current.employment_country_code === "FR" && current.work_region_code) {
    candidates.push({
      criteria: [
        "Même métier",
        regionLabel(current.work_region_code),
        workRatioLabel(current.work_ratio_basis_points),
      ],
      filters: { ...baseFilters, workRegionCodes: [current.work_region_code] },
    });
  }
  if (promotion) {
    candidates.push({
      criteria: [...baseCriteria, "Même période de diplôme"],
      filters: { ...baseFilters, graduationYearBands: [promotion] },
    });
  }
  candidates.push(
    { criteria: baseCriteria, filters: baseFilters },
    {
      criteria: [`Même domaine · ${current.domain_label}`],
      filters: { domainCategoryIds: [current.domain_id] },
    },
  );
  let criteria = candidates[0]!.criteria;
  let filters = candidates[0]!.filters;
  let statistics: StatisticsBody = {};
  for (const candidate of candidates) {
    statistics = await query(candidate.filters);
    criteria = candidate.criteria;
    filters = candidate.filters;
    if (statistics.current?.suppressed === false) break;
  }
  const aggregate = statistics.current?.totalCompensation;
  const visible = statistics.current?.suppressed === false && aggregate;
  const [benefitStatistics, ownBenefits] = visible
    ? await Promise.all([
        query(filters, true),
        dependencies.db
          .prepare(
            `SELECT category_id, numeric_value_scaled, scale FROM snapshot_benefit WHERE snapshot_id = ? AND category_id IN ('benefit_remote', 'benefit_leave')`,
          )
          .bind(current.snapshot_id)
          .all<OwnBenefitRow>(),
      ])
    : [null, null];
  const ownNumeric = (categoryId: string) => {
    const benefit = ownBenefits?.results.find((row) => row.category_id === categoryId);
    return benefit?.numeric_value_scaled != null && benefit.scale
      ? benefit.numeric_value_scaled / benefit.scale
      : null;
  };
  const groupNumeric = (categoryId: string, field: "averageNumeric" | "medianNumeric") =>
    benefitStatistics?.benefitInsights?.find((insight) => insight.categoryId === categoryId)?.[
      field
    ] ?? null;
  return {
    comparison: visible
      ? {
          suppressed: false,
          sampleSize: statistics.current?.sampleSize,
          medianTotalCompensationEuros: aggregate.medianEuros,
          meanTotalCompensationEuros: aggregate.meanEuros,
          criteria,
          filters,
          metrics: {
            remote: {
              own: ownNumeric("benefit_remote"),
              group: groupNumeric("benefit_remote", "averageNumeric"),
            },
            leave: {
              own: ownNumeric("benefit_leave"),
              group: groupNumeric("benefit_leave", "medianNumeric"),
            },
          },
        }
      : { suppressed: true, criteria, filters },
    trends: {
      totalCompensationEvolutionPercent: statistics.evolution?.totalCompensationPercent ?? null,
    },
  };
}

function graduationYearBand(year: number): string {
  if (year < 2000) return "before_2000";
  if (year < 2010) return "2000_2009";
  if (year < 2020) return "2010_2019";
  return "2020_plus";
}

function regionLabel(code: string): string {
  const labels: Record<string, string> = {
    "FR-ARA": "Auvergne-Rhône-Alpes",
    "FR-BFC": "Bourgogne-Franche-Comté",
    "FR-BRE": "Bretagne",
    "FR-CVL": "Centre-Val de Loire",
    "FR-COR": "Corse",
    "FR-GES": "Grand Est",
    "FR-HDF": "Hauts-de-France",
    "FR-IDF": "Île-de-France",
    "FR-NOR": "Normandie",
    "FR-NAQ": "Nouvelle-Aquitaine",
    "FR-OCC": "Occitanie",
    "FR-PDL": "Pays de la Loire",
    "FR-PAC": "Provence-Alpes-Côte d’Azur",
  };
  return labels[code] ?? code;
}

function profileMissingFields(
  profile: ProfileRow | null,
  current: ActivitySnapshotRow | null,
): string[] {
  const missing: string[] = [];
  if (!profile?.graduation_year) missing.push("Année de diplôme");
  if (!profile?.specialty) missing.push("Spécialité de formation");
  if (!current) missing.push("Activité principale");
  if (current && !current.employer_name) missing.push("Organisation employeuse");
  if (current && current.fixed_compensation_eur_minor === null) missing.push("Rémunération fixe");
  if (current && current.variable_compensation_eur_minor === null)
    missing.push("Rémunération variable");
  if (current && !current.work_mode) missing.push("Organisation du travail");
  return missing;
}

function profilePayload(profile: ProfileRow | null, missingFields: string[]) {
  const total = 5;
  return {
    displayName: profile?.display_name ?? null,
    graduationYear: profile?.graduation_year ?? null,
    completionPercent: Math.round(((total - Math.min(missingFields.length, total)) / total) * 100),
  };
}

function workRatioBand(basisPoints: number): string {
  if (basisPoints < 5000) return "under_50";
  if (basisPoints < 8000) return "50_79";
  if (basisPoints < 10000) return "80_99";
  return "full_time";
}

function workRatioLabel(basisPoints: number): string {
  return basisPoints === 10000 ? "Temps plein" : "Temps partiel";
}
function countryLabel(code: string): string {
  return code === "FR" ? "France" : code;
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
