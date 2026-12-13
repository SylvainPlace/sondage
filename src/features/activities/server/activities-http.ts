import type { D1Database } from "@cloudflare/workers-types";

import { validRegion } from "@/lib/work-location";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import {
  amountToMinor,
  deriveWorkSchedule,
  remoteDaysToScaled,
} from "@/features/activities/compensation";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

import {
  normalizeSnapshotInput,
  snapshotInputError,
  type ActivitySnapshotInput,
} from "./activity-history-http";
import { communitySuggestion } from "./community-suggestion";
import {
  frankfurterEcbExchangeRateProvider,
  type ExchangeRateProvider,
} from "./exchange-rate-provider";

interface ActivitiesDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createActivityId?: () => string;
  createSnapshotId?: () => string;
  createBenefitId?: () => string;
  exchangeRateProvider?: ExchangeRateProvider;
}

interface CreateActivityInput extends ActivitySnapshotInput {
  employerName?: string | null;
  domainCategoryId: string;
  occupationCategoryId: string;
  startedOn?: string | null;
  isPrimary?: boolean;
}

type NormalizedSnapshot = Awaited<ReturnType<typeof normalizeSnapshotInput>>;

interface ActivityRow {
  activity_id: string;
  is_primary: number;
  started_on: string | null;
  ended_on: string | null;
  employer_name: string | null;
  employment_relation: string;
  organization_nature: string | null;
  domain_id: string;
  domain_label: string;
  occupation_id: string;
  occupation_label: string;
  job_title: string;
  sector_id: string;
  sector_label: string;
  employment_country_code: string;
  work_region_code: string | null;
  snapshot_id: string;
  observed_on: string;
  fixed_compensation_eur_minor: number;
  variable_compensation_eur_minor: number | null;
  work_ratio_basis_points: number;
  weekly_minutes: number;
  compensation_currency: string;
}

interface TaxonomyOptionRow {
  id: string;
  parent_id: string | null;
  label: string;
  value_type?: string;
  default_unit?: string | null;
}

const EMPLOYMENT_RELATIONS = new Set([
  "permanent",
  "fixed_term",
  "civil_servant",
  "public_contract",
  "independent",
  "apprenticeship",
  "internship",
  "volunteer",
  "other",
]);

const ORGANIZATION_NATURES = new Set([
  "private",
  "public",
  "association",
  "cooperative",
  "independent",
]);

export function createActivitiesHandler(dependencies: ActivitiesDependencies) {
  const now = dependencies.now ?? (() => new Date());
  const createActivityId =
    dependencies.createActivityId ?? (() => `activity_${crypto.randomUUID()}`);
  const createSnapshotId =
    dependencies.createSnapshotId ?? (() => `snapshot_${crypto.randomUUID()}`);
  const createBenefitId = dependencies.createBenefitId ?? (() => `benefit_${crypto.randomUUID()}`);
  const exchangeRateProvider =
    dependencies.exchangeRateProvider ?? frankfurterEcbExchangeRateProvider;

  return async function handleActivities(request: Request): Promise<Response> {
    const cookies = parseCookies(request.headers.get("cookie"));
    const token = cookies.get("__Host-alumni_session");
    if (!token) return unauthorized();
    const session = await authenticateSession(
      new SessionRepository(dependencies.db),
      token,
      dependencies.sessionPepper,
      now(),
    );
    if (!session) return unauthorized();

    const activityId = activityIdFromUrl(request.url);
    if (request.method === "GET" && !activityId) {
      const [activities, options] = await Promise.all([
        loadActivities(dependencies.db, session.accountId),
        loadActivityOptions(dependencies.db),
      ]);
      return Response.json({ activities, options });
    }
    if (!["POST", "PUT", "DELETE"].includes(request.method)) {
      return new Response(null, { status: 405 });
    }

    if (
      !(await hasValidCsrf(request, cookies, session.csrfTokenHash, dependencies.sessionPepper))
    ) {
      return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
    }

    if (request.method === "DELETE") {
      if (!activityId) return new Response(null, { status: 405 });
      const result = await dependencies.db
        .prepare("DELETE FROM professional_activity WHERE id = ? AND account_id = ?")
        .bind(activityId, session.accountId)
        .run();
      return result.meta.changes === 0
        ? Response.json({ error: { code: "not_found" } }, { status: 404 })
        : new Response(null, { status: 204 });
    }

    const body = await request.json();
    if (!isJsonObject(body)) return invalidActivity({ form: "Le formulaire est invalide." });
    if (Object.hasOwn(body, "accountId")) {
      return Response.json({ error: { code: "account_scope_forbidden" } }, { status: 400 });
    }
    if (request.method === "POST" && body.action === "suggest") {
      if (
        (body.kind !== "job" && body.kind !== "employer") ||
        typeof body.value !== "string" ||
        body.value.length > 200
      )
        return Response.json({ error: { code: "invalid_suggestion" } }, { status: 400 });
      const suggestion = await communitySuggestion(
        dependencies.db,
        session.accountId,
        body.kind,
        body.value,
      );
      return Response.json({ suggestion }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (request.method === "PUT" && isPrimaryOnlyInput(body)) {
      return setPrimaryActivity(
        dependencies.db,
        session.accountId,
        activityId,
        body.isPrimary,
        now(),
      );
    }
    const fields = await validateActivityInput(dependencies.db, body);
    if (Object.keys(fields).length > 0) return invalidActivity(fields);
    const input = body as unknown as CreateActivityInput;
    const recordedAt = now();
    const observedOn = input.observedOn ?? isoDate(recordedAt);
    const normalized = await normalizeSnapshotInput(
      dependencies.db,
      input,
      observedOn,
      exchangeRateProvider,
      createBenefitId,
    ).catch(snapshotInputError);
    if ("error" in normalized) return invalidActivity(normalized.error);
    if (request.method === "PUT") {
      if (!activityId) return new Response(null, { status: 405 });
      const existing = await dependencies.db
        .prepare(
          `SELECT id, occupation_category_id, employer_name, is_primary, ended_on
           FROM professional_activity WHERE id = ? AND account_id = ?`,
        )
        .bind(activityId, session.accountId)
        .first<{
          id: string;
          occupation_category_id: string;
          employer_name: string | null;
          is_primary: number;
          ended_on: string | null;
        }>();
      if (!existing) return Response.json({ error: { code: "not_found" } }, { status: 404 });
      if (existing.ended_on !== null) {
        return Response.json({ error: { code: "activity_closed" } }, { status: 409 });
      }

      const employerChanged =
        input.employerName !== undefined && input.employerName !== existing.employer_name;
      if (input.occupationCategoryId !== existing.occupation_category_id || employerChanged) {
        const transitioned = await transitionActivity(
          dependencies.db,
          session.accountId,
          existing,
          input,
          recordedAt,
          createActivityId,
          createSnapshotId,
          normalized,
        );
        const activity = (await loadActivities(dependencies.db, session.accountId)).find(
          (candidate) => candidate.id === transitioned.activityId,
        );
        return Response.json(
          {
            activity,
            closedActivityId: activityId,
            closedOn: transitioned.closedOn,
          },
          { status: 201 },
        );
      }

      const latestSnapshot = await dependencies.db
        .prepare(
          `SELECT id FROM situation_snapshot WHERE activity_id = ?
           ORDER BY observed_on DESC, recorded_at DESC, rowid DESC LIMIT 1`,
        )
        .bind(activityId)
        .first<{ id: string }>();
      if (!latestSnapshot) {
        return Response.json({ error: { code: "snapshot_not_found" } }, { status: 409 });
      }
      const updates = [
        ...(input.isPrimary === true
          ? [
              dependencies.db
                .prepare(
                  "UPDATE professional_activity SET is_primary = 0, updated_at = ? WHERE account_id = ? AND ended_on IS NULL",
                )
                .bind(recordedAt.toISOString(), session.accountId),
              dependencies.db
                .prepare(
                  "UPDATE professional_activity SET is_primary = 1, updated_at = ? WHERE id = ? AND account_id = ? AND ended_on IS NULL",
                )
                .bind(recordedAt.toISOString(), activityId, session.accountId),
            ]
          : input.isPrimary === false
            ? [
                dependencies.db
                  .prepare(
                    "UPDATE professional_activity SET is_primary = 0, updated_at = ? WHERE id = ? AND account_id = ?",
                  )
                  .bind(recordedAt.toISOString(), activityId, session.accountId),
              ]
            : []),
        dependencies.db
          .prepare(
            `UPDATE professional_activity
             SET started_on = COALESCE(?, started_on), employer_name = COALESCE(?, employer_name),
                 updated_at = ?
             WHERE id = ? AND account_id = ?`,
          )
          .bind(
            input.startedOn ?? null,
            input.employerName === undefined ? null : input.employerName,
            recordedAt.toISOString(),
            activityId,
            session.accountId,
          ),
        dependencies.db
          .prepare(
            `UPDATE situation_snapshot
             SET observed_on = COALESCE(?, observed_on), job_title = ?, employment_relation = ?,
                 organization_nature = ?, sector_category_id = ?, employment_country_code = ?, work_region_code = ?,
                 fixed_compensation_minor = ?, variable_compensation_minor = ?,
                 compensation_currency = ?,
                 fixed_compensation_eur_minor = ?, variable_compensation_eur_minor = ?,
                 total_compensation_fte_eur_minor = ?, exchange_rate_millionths = ?,
                 exchange_rate_date = ?, exchange_rate_source = ?,
                 work_ratio_basis_points = ?, weekly_minutes = ?, work_mode = ?,
                 remote_days_per_week_scaled = ?, updated_at = ?
             WHERE id = ?`,
          )
          .bind(
            input.observedOn ?? null,
            input.jobTitle,
            input.employmentRelation,
            input.organizationNature ?? null,
            input.sectorCategoryId,
            input.employmentCountryCode,
            input.workRegionCode ?? null,
            normalized.fixedMinor,
            normalized.variableMinor,
            normalized.currency,
            normalized.fixedEurMinor,
            normalized.variableEurMinor,
            normalized.fullTimeEquivalentEurMinor,
            normalized.quote.rateMillionths,
            normalized.quote.rateDate,
            normalized.quote.source,
            normalized.schedule.workRatioBasisPoints,
            normalized.schedule.weeklyMinutes,
            input.workMode ?? null,
            normalized.remoteDaysScaled,
            recordedAt.toISOString(),
            latestSnapshot.id,
          ),
        dependencies.db
          .prepare("DELETE FROM snapshot_benefit WHERE snapshot_id = ?")
          .bind(latestSnapshot.id),
        ...benefitInsertStatements(
          dependencies.db,
          latestSnapshot.id,
          normalized,
          recordedAt.toISOString(),
        ),
      ];
      await dependencies.db.batch(updates);
      const updated = (await loadActivities(dependencies.db, session.accountId)).find(
        (activity) => activity.id === activityId,
      );
      return Response.json({ activity: updated });
    }

    const newActivityId = createActivityId();
    const snapshotId = createSnapshotId();

    const isPrimary =
      input.isPrimary ??
      !(await dependencies.db
        .prepare(
          "SELECT 1 AS present FROM professional_activity WHERE account_id = ? AND ended_on IS NULL LIMIT 1",
        )
        .bind(session.accountId)
        .first());
    const statements = [
      ...(isPrimary
        ? [
            dependencies.db
              .prepare(
                "UPDATE professional_activity SET is_primary = 0, updated_at = ? WHERE account_id = ? AND ended_on IS NULL",
              )
              .bind(recordedAt.toISOString(), session.accountId),
          ]
        : []),
      dependencies.db
        .prepare(
          `INSERT INTO professional_activity (
             id, account_id, occupation_category_id, employer_name, started_on, is_primary, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          newActivityId,
          session.accountId,
          input.occupationCategoryId,
          input.employerName ?? null,
          input.startedOn ?? null,
          isPrimary ? 1 : 0,
          recordedAt.toISOString(),
          recordedAt.toISOString(),
        ),
      dependencies.db
        .prepare(
          `INSERT INTO situation_snapshot (
             id, activity_id, observed_on, recorded_at, job_title, employment_relation,
             organization_nature, sector_category_id, employment_country_code, work_region_code,
             fixed_compensation_minor, variable_compensation_minor, compensation_currency,
             fixed_compensation_eur_minor, variable_compensation_eur_minor,
             total_compensation_fte_eur_minor, exchange_rate_millionths,
             exchange_rate_date, exchange_rate_source, work_ratio_basis_points, weekly_minutes,
             work_mode, remote_days_per_week_scaled, source, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'alumni', ?)`,
        )
        .bind(
          snapshotId,
          newActivityId,
          observedOn,
          recordedAt.toISOString(),
          input.jobTitle,
          input.employmentRelation,
          input.organizationNature ?? null,
          input.sectorCategoryId,
          input.employmentCountryCode,
          input.workRegionCode ?? null,
          normalized.fixedMinor,
          normalized.variableMinor,
          normalized.currency,
          normalized.fixedEurMinor,
          normalized.variableEurMinor,
          normalized.fullTimeEquivalentEurMinor,
          normalized.quote.rateMillionths,
          normalized.quote.rateDate,
          normalized.quote.source,
          normalized.schedule.workRatioBasisPoints,
          normalized.schedule.weeklyMinutes,
          input.workMode ?? null,
          normalized.remoteDaysScaled,
          recordedAt.toISOString(),
        ),
      ...benefitInsertStatements(dependencies.db, snapshotId, normalized, recordedAt.toISOString()),
    ];
    try {
      await dependencies.db.batch(statements);
    } catch (error: unknown) {
      if (isConstraintError(error)) {
        return Response.json({ error: { code: "primary_conflict" } }, { status: 409 });
      }
      throw error;
    }

    const activities = await loadActivities(dependencies.db, session.accountId);
    return Response.json(
      { activity: activities.find((activity) => activity.id === newActivityId) },
      { status: 201 },
    );
  };
}

async function allocateSnapshotId(db: D1Database, createSnapshotId: () => string): Promise<string> {
  const candidate = createSnapshotId();
  const existing = await db
    .prepare("SELECT id FROM situation_snapshot WHERE id = ?")
    .bind(candidate)
    .first<{ id: string }>();
  return existing ? `snapshot_${crypto.randomUUID()}` : candidate;
}

function benefitInsertStatements(
  db: D1Database,
  snapshotId: string,
  normalized: NormalizedSnapshot,
  recordedAt: string,
) {
  return normalized.benefits.map((benefit) =>
    db
      .prepare(
        `INSERT INTO snapshot_benefit (
           id, snapshot_id, category_id, raw_label, numeric_value_scaled, scale,
           unit, amount_minor, currency, text_value, employer_share_basis_points, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        benefit.id,
        snapshotId,
        benefit.categoryId,
        benefit.rawLabel,
        benefit.numericValueScaled,
        benefit.scale,
        benefit.unit,
        benefit.amountMinor,
        benefit.currency,
        benefit.textValue,
        benefit.employerShareBasisPoints,
        recordedAt,
      ),
  );
}

async function transitionActivity(
  db: D1Database,
  accountId: string,
  previous: {
    id: string;
    is_primary: number;
    ended_on: string | null;
    employer_name: string | null;
  },
  input: CreateActivityInput,
  recordedAt: Date,
  createActivityId: () => string,
  createSnapshotId: () => string,
  normalized: NormalizedSnapshot,
): Promise<{ activityId: string; closedOn: string }> {
  const activityId = createActivityId();
  const snapshotId = await allocateSnapshotId(db, createSnapshotId);
  const transitionDate = input.startedOn ?? isoDate(recordedAt);
  const isPrimary = input.isPrimary ?? previous.is_primary === 1;
  const statements = [
    ...(isPrimary
      ? [
          db
            .prepare(
              "UPDATE professional_activity SET is_primary = 0, updated_at = ? WHERE account_id = ? AND ended_on IS NULL",
            )
            .bind(recordedAt.toISOString(), accountId),
        ]
      : []),
    db
      .prepare(
        `UPDATE professional_activity
         SET ended_on = ?, is_primary = 0, updated_at = ?
         WHERE id = ? AND account_id = ?`,
      )
      .bind(transitionDate, recordedAt.toISOString(), previous.id, accountId),
    db
      .prepare(
        `INSERT INTO professional_activity (
           id, account_id, occupation_category_id, employer_name, started_on, is_primary,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        activityId,
        accountId,
        input.occupationCategoryId,
        input.employerName === undefined ? previous.employer_name : input.employerName,
        transitionDate,
        isPrimary ? 1 : 0,
        recordedAt.toISOString(),
        recordedAt.toISOString(),
      ),
    db
      .prepare(
        `INSERT INTO situation_snapshot (
           id, activity_id, observed_on, recorded_at, job_title, employment_relation,
           organization_nature, sector_category_id, employment_country_code, work_region_code,
           fixed_compensation_minor, variable_compensation_minor, compensation_currency,
           fixed_compensation_eur_minor, variable_compensation_eur_minor,
           total_compensation_fte_eur_minor, exchange_rate_millionths,
           exchange_rate_date, exchange_rate_source, work_ratio_basis_points, weekly_minutes,
           work_mode, remote_days_per_week_scaled, source, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'alumni', ?)`,
      )
      .bind(
        snapshotId,
        activityId,
        input.observedOn ?? transitionDate,
        recordedAt.toISOString(),
        input.jobTitle,
        input.employmentRelation,
        input.organizationNature ?? null,
        input.sectorCategoryId,
        input.employmentCountryCode,
        input.workRegionCode ?? null,
        normalized.fixedMinor,
        normalized.variableMinor,
        normalized.currency,
        normalized.fixedEurMinor,
        normalized.variableEurMinor,
        normalized.fullTimeEquivalentEurMinor,
        normalized.quote.rateMillionths,
        normalized.quote.rateDate,
        normalized.quote.source,
        normalized.schedule.workRatioBasisPoints,
        normalized.schedule.weeklyMinutes,
        input.workMode ?? null,
        normalized.remoteDaysScaled,
        recordedAt.toISOString(),
      ),
    ...benefitInsertStatements(db, snapshotId, normalized, recordedAt.toISOString()),
  ];
  await db.batch(statements);
  return { activityId, closedOn: transitionDate };
}

async function setPrimaryActivity(
  db: D1Database,
  accountId: string,
  activityId: string | null,
  isPrimary: boolean,
  now: Date,
): Promise<Response> {
  if (!activityId) return new Response(null, { status: 405 });
  const activity = await db
    .prepare("SELECT id, ended_on FROM professional_activity WHERE id = ? AND account_id = ?")
    .bind(activityId, accountId)
    .first<{ id: string; ended_on: string | null }>();
  if (!activity) return Response.json({ error: { code: "not_found" } }, { status: 404 });
  if (activity.ended_on !== null && isPrimary) {
    return Response.json({ error: { code: "activity_closed" } }, { status: 409 });
  }
  const recordedAt = now.toISOString();
  const statements = isPrimary
    ? [
        db
          .prepare(
            "UPDATE professional_activity SET is_primary = 0, updated_at = ? WHERE account_id = ? AND ended_on IS NULL",
          )
          .bind(recordedAt, accountId),
        db
          .prepare(
            "UPDATE professional_activity SET is_primary = 1, updated_at = ? WHERE id = ? AND account_id = ?",
          )
          .bind(recordedAt, activityId, accountId),
      ]
    : [
        db
          .prepare(
            "UPDATE professional_activity SET is_primary = 0, updated_at = ? WHERE id = ? AND account_id = ?",
          )
          .bind(recordedAt, activityId, accountId),
      ];
  await db.batch(statements);
  const updated = (await loadActivities(db, accountId)).find(
    (candidate) => candidate.id === activityId,
  );
  return Response.json({ activity: updated });
}

async function loadActivityOptions(db: D1Database) {
  const [aliases, domainsResult, occupationsResult, sectorsResult, benefitsResult] =
    await Promise.all([
      db
        .prepare(
          "SELECT category_id, normalized_value FROM taxonomy_alias WHERE kind='occupation' AND match_mode='exact'",
        )
        .all<{ category_id: string; normalized_value: string }>(),
      db
        .prepare(
          `SELECT id, parent_id, label FROM taxonomy_category
         WHERE kind = 'domain' AND active = 1 ORDER BY sort_order, label`,
        )
        .all<TaxonomyOptionRow>(),
      db
        .prepare(
          `SELECT id, parent_id, label FROM taxonomy_category
         WHERE kind = 'occupation' AND active = 1 ORDER BY sort_order, label`,
        )
        .all<TaxonomyOptionRow>(),
      db
        .prepare(
          `SELECT id, parent_id, label FROM taxonomy_category
         WHERE kind = 'sector' AND active = 1 ORDER BY sort_order, label`,
        )
        .all<TaxonomyOptionRow>(),
      db
        .prepare(
          `SELECT id, parent_id, label, value_type, default_unit FROM taxonomy_category
         WHERE kind = 'benefit' AND active = 1 ORDER BY sort_order, label`,
        )
        .all<TaxonomyOptionRow>(),
    ]);

  return {
    synonyms: Object.fromEntries(
      occupationsResult.results.map(({ id }) => [
        id,
        aliases.results.filter((a) => a.category_id === id).map((a) => a.normalized_value),
      ]),
    ),
    domains: domainsResult.results.map((domain) => ({
      id: domain.id,
      label: domain.label,
      occupations: occupationsResult.results
        .filter((occupation) => occupation.parent_id === domain.id)
        .map(({ id, label }) => ({ id, label })),
    })),
    sectors: sectorsResult.results.map(({ id, label }) => ({ id, label })),
    benefits: benefitsResult.results.map(({ id, label, value_type, default_unit }) => ({
      id,
      label,
      valueType: value_type,
      defaultUnit: default_unit ?? null,
    })),
  };
}

function activityIdFromUrl(url: string): string | null {
  const match = new URL(url).pathname.match(/^\/api\/activities\/([^/]+)$/);
  const encodedId = match?.[1];
  return encodedId ? decodeURIComponent(encodedId) : null;
}

function isPrimaryOnlyInput(input: Record<string, unknown>): input is { isPrimary: boolean } {
  return Object.keys(input).length === 1 && typeof input.isPrimary === "boolean";
}

function isConstraintError(error: unknown): boolean {
  return error instanceof Error && /constraint|unique/i.test(error.message);
}

async function validateActivityInput(
  db: D1Database,
  input: Record<string, unknown>,
): Promise<Record<string, string>> {
  const fields: Record<string, string> = {};
  if (!EMPLOYMENT_RELATIONS.has(String(input.employmentRelation))) {
    fields.employmentRelation = "Choisissez une relation d’emploi valide.";
  }
  if (
    input.organizationNature != null &&
    !ORGANIZATION_NATURES.has(String(input.organizationNature))
  ) {
    fields.organizationNature = "Choisissez une nature d’organisation valide.";
  }
  if (input.employerName != null && typeof input.employerName !== "string") {
    fields.employerName = "Indiquez un nom d’organisation valide.";
  }
  if (input.isPrimary != null && typeof input.isPrimary !== "boolean") {
    fields.isPrimary = "Précisez si l’activité est principale.";
  }
  if (typeof input.jobTitle !== "string" || input.jobTitle.trim().length === 0) {
    fields.jobTitle = "Indiquez votre intitulé de poste.";
  }
  if (!validRegion(input.employmentCountryCode, input.workRegionCode))
    fields.workRegionCode = "Choisissez une région française valide.";
  if (!isCountryCode(input.employmentCountryCode)) {
    fields.employmentCountryCode = "Indiquez un code pays à deux lettres.";
  }
  if (input.startedOn != null && !isIsoDate(input.startedOn)) {
    fields.startedOn = "Indiquez une date valide.";
  }
  if (input.observedOn != null && !isIsoDate(input.observedOn)) {
    fields.observedOn = "Indiquez une date d’observation valide.";
  }
  const currency =
    typeof input.compensationCurrency === "string" ? input.compensationCurrency : "EUR";
  const fixedAmount = input.fixedCompensationAmount ?? input.fixedCompensationEuros;
  try {
    amountToMinor(Number(fixedAmount), currency);
  } catch {
    fields[
      Object.hasOwn(input, "fixedCompensationAmount")
        ? "fixedCompensationAmount"
        : "fixedCompensationEuros"
    ] = "Indiquez un montant et une devise cohérents.";
  }
  if (typeof input.variableCompensationKnown !== "boolean") {
    fields.variableCompensationKnown = "Précisez si la part variable est connue.";
  } else if (input.variableCompensationKnown) {
    const variableAmount = input.variableCompensationAmount ?? input.variableCompensationEuros;
    try {
      if (variableAmount === undefined) throw new RangeError("Missing variable compensation.");
      amountToMinor(Number(variableAmount), currency);
    } catch {
      fields[
        Object.hasOwn(input, "variableCompensationAmount")
          ? "variableCompensationAmount"
          : "variableCompensationEuros"
      ] = "Indiquez une part variable cohérente.";
    }
  }
  try {
    deriveWorkSchedule({
      workRatioPercent:
        typeof input.workRatioPercent === "number" ? input.workRatioPercent : undefined,
      weeklyHours: typeof input.weeklyHours === "number" ? input.weeklyHours : undefined,
    });
  } catch {
    fields.workSchedule =
      "Vérifiez la durée hebdomadaire (0 à 168 h, hors zéro) et la quotité (plus de 0 à 100 %). À partir de 35 h, indiquez 100 %.";
  }
  if (input.remoteDaysPerWeek != null) {
    try {
      remoteDaysToScaled(Number(input.remoteDaysPerWeek));
    } catch {
      fields.remoteDaysPerWeek = "Indiquez entre zéro et cinq jours, par demi-journée.";
    }
  }

  const occupation =
    typeof input.occupationCategoryId === "string"
      ? await db
          .prepare(
            `SELECT parent_id FROM taxonomy_category
             WHERE id = ? AND kind = 'occupation' AND active = 1`,
          )
          .bind(input.occupationCategoryId)
          .first<{ parent_id: string }>()
      : null;
  if (!occupation || occupation.parent_id !== input.domainCategoryId) {
    fields.occupationCategoryId = "Choisissez un métier du domaine sélectionné.";
  }

  const sector =
    typeof input.sectorCategoryId === "string"
      ? await db
          .prepare(
            `SELECT id FROM taxonomy_category
             WHERE id = ? AND kind = 'sector' AND active = 1`,
          )
          .bind(input.sectorCategoryId)
          .first<{ id: string }>()
      : null;
  if (!sector) fields.sectorCategoryId = "Choisissez un secteur valide.";

  return fields;
}

async function loadActivities(db: D1Database, accountId: string) {
  const result = await db
    .prepare(
      `SELECT activity.id AS activity_id, activity.is_primary, activity.started_on,
              activity.ended_on, activity.employer_name,
              snapshot.employment_relation, snapshot.organization_nature,
              domain.id AS domain_id, domain.label AS domain_label,
              occupation.id AS occupation_id, occupation.label AS occupation_label,
              snapshot.job_title,
              sector.id AS sector_id, sector.label AS sector_label,
              snapshot.employment_country_code, snapshot.work_region_code,
              snapshot.id AS snapshot_id, snapshot.observed_on,
              snapshot.fixed_compensation_eur_minor,
              snapshot.variable_compensation_eur_minor,
              snapshot.work_ratio_basis_points, snapshot.weekly_minutes,
              snapshot.compensation_currency
       FROM professional_activity AS activity
       INNER JOIN taxonomy_category AS occupation
         ON occupation.id = activity.occupation_category_id
       INNER JOIN taxonomy_category AS domain ON domain.id = occupation.parent_id
       INNER JOIN situation_snapshot AS snapshot ON snapshot.id = (
         SELECT candidate.id FROM situation_snapshot AS candidate
         WHERE candidate.activity_id = activity.id
         ORDER BY candidate.observed_on DESC, candidate.recorded_at DESC, candidate.rowid DESC LIMIT 1
       )
       INNER JOIN taxonomy_category AS sector ON sector.id = snapshot.sector_category_id
       WHERE activity.account_id = ?
       ORDER BY activity.is_primary DESC, activity.created_at ASC`,
    )
    .bind(accountId)
    .all<ActivityRow>();

  return result.results.map((row) => ({
    id: row.activity_id,
    isPrimary: row.is_primary === 1,
    startedOn: row.started_on,
    endedOn: row.ended_on,
    employerName: row.employer_name,
    employmentRelation: row.employment_relation,
    organizationNature: row.organization_nature,
    domain: { id: row.domain_id, label: row.domain_label },
    occupation: { id: row.occupation_id, label: row.occupation_label },
    jobTitle: row.job_title,
    sector: { id: row.sector_id, label: row.sector_label },
    employmentCountryCode: row.employment_country_code,
    ...(row.work_region_code ? { workRegionCode: row.work_region_code } : {}),
    currentSnapshot: {
      id: row.snapshot_id,
      observedOn: row.observed_on,
      fixedCompensationEuros: row.fixed_compensation_eur_minor / 100,
      variableCompensationKnown: row.variable_compensation_eur_minor !== null,
      variableCompensationEuros:
        row.variable_compensation_eur_minor === null
          ? null
          : row.variable_compensation_eur_minor / 100,
      workRatioPercent: row.work_ratio_basis_points / 100,
      weeklyHours: row.weekly_minutes / 60,
      currency: row.compensation_currency,
    },
  }));
}

async function hasValidCsrf(
  request: Request,
  cookies: Map<string, string>,
  expectedHash: string | null,
  pepper: string,
): Promise<boolean> {
  const csrfToken = cookies.get("__Host-alumni_csrf");
  return Boolean(
    request.headers.get("origin") === new URL(request.url).origin &&
    csrfToken &&
    csrfToken === request.headers.get("x-csrf-token") &&
    expectedHash &&
    (await hashOpaqueToken(csrfToken, pepper)) === expectedHash,
  );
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

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCountryCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && isoDate(new Date(timestamp)) === value;
}

function invalidActivity(fields: Record<string, string>): Response {
  return Response.json({ error: { code: "invalid_activity", fields } }, { status: 422 });
}

function unauthorized(): Response {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}
