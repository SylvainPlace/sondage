import type { D1Database } from "@cloudflare/workers-types";

import { validRegion } from "@/lib/work-location";
import { SessionRepository } from "@/features/accounts/server/session-repository";
import { authenticateSession } from "@/features/accounts/server/session-service";
import {
  amountToMinor,
  convertMinorToEur,
  deriveWorkSchedule,
  fullTimeEquivalent,
  remoteDaysToScaled,
} from "@/features/activities/compensation";
import { deriveActivityFreshness } from "@/features/activities/freshness";
import { hashOpaqueToken } from "@/lib/security/opaque-token";

import {
  frankfurterEcbExchangeRateProvider,
  type ExchangeRateProvider,
} from "./exchange-rate-provider";

export interface ActivityHistoryDependencies {
  db: D1Database;
  sessionPepper: string;
  now?: () => Date;
  createSnapshotId?: () => string;
  createBenefitId?: () => string;
  exchangeRateProvider?: ExchangeRateProvider;
}

export interface ActivitySnapshotInput {
  employmentRelation: string;
  organizationNature?: string | null;
  jobTitle: string;
  sectorCategoryId: string;
  employmentCountryCode: string;
  workRegionCode?: string | null;
  observedOn?: string;
  compensationCurrency?: string;
  fixedCompensationAmount?: number;
  fixedCompensationEuros?: number;
  variableCompensationKnown: boolean;
  variableCompensationAmount?: number | null;
  variableCompensationEuros?: number | null;
  workRatioPercent?: number | null;
  weeklyHours?: number | null;
  workMode?: string | null;
  remoteDaysPerWeek?: number | null;
  benefits?: BenefitInput[];
}

export interface BenefitInput {
  categoryId: string;
  rawLabel?: string | null;
  numericValue?: number | null;
  amount?: number | null;
  currency?: string | null;
  textValue?: string | null;
  present?: boolean | null;
  employerSharePercent?: number | null;
}

interface SnapshotRow {
  id: string;
  observed_on: string;
  recorded_at: string;
  job_title: string;
  employment_relation: string;
  organization_nature: string | null;
  sector_id: string;
  sector_label: string;
  employment_country_code: string;
  work_region_code: string | null;
  fixed_compensation_minor: number;
  variable_compensation_minor: number | null;
  fixed_compensation_eur_minor: number;
  variable_compensation_eur_minor: number | null;
  exchange_rate_millionths: number | null;
  exchange_rate_date: string | null;
  exchange_rate_source: string | null;
  work_ratio_basis_points: number;
  weekly_minutes: number;
  compensation_currency: string;
  total_compensation_fte_eur_minor: number | null;
  work_mode: string | null;
  remote_days_per_week_scaled: number | null;
}

interface BenefitRow {
  id: string;
  snapshot_id: string;
  category_id: string;
  label: string;
  value_type: string;
  raw_label: string | null;
  numeric_value_scaled: number | null;
  scale: number | null;
  unit: string | null;
  amount_minor: number | null;
  currency: string | null;
  text_value: string | null;
  employer_share_basis_points: number | null;
}

export interface NormalizedBenefit {
  id: string;
  categoryId: string;
  label: string;
  valueType: string;
  rawLabel: string | null;
  numericValueScaled: number | null;
  scale: number | null;
  unit: string | null;
  amountMinor: number | null;
  currency: string | null;
  textValue: string | null;
  employerShareBasisPoints: number | null;
}

interface ConfirmationRow {
  id: string;
  confirmed_on: string;
  recorded_at: string;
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

const WORK_MODES = new Set(["onsite", "hybrid", "full_remote"]);

export function createActivityHistoryHandler(
  dependencies: ActivityHistoryDependencies,
): (request: Request) => Promise<Response> {
  const now = dependencies.now ?? (() => new Date());
  const createSnapshotId =
    dependencies.createSnapshotId ?? (() => `snapshot_${crypto.randomUUID()}`);
  const createBenefitId = dependencies.createBenefitId ?? (() => `benefit_${crypto.randomUUID()}`);
  const exchangeRateProvider =
    dependencies.exchangeRateProvider ?? frankfurterEcbExchangeRateProvider;

  return async function handleActivityHistory(request: Request): Promise<Response> {
    const session = await resolveSession(request, dependencies, now);
    if (!session) return unauthorized();

    const activityId = activityIdFromUrl(request.url);
    if (!activityId) return new Response(null, { status: 404 });
    const activity = await dependencies.db
      .prepare(
        `SELECT id, ended_on FROM professional_activity
         WHERE id = ? AND account_id = ?`,
      )
      .bind(activityId, session.accountId)
      .first<{ id: string; ended_on: string | null }>();
    if (!activity) return notFound();

    if (request.method === "GET") {
      if (
        new URL(request.url).pathname !==
        `/api/activities/${encodeURIComponent(activityId)}/snapshots`
      ) {
        return new Response(null, { status: 404 });
      }
      return loadHistory(dependencies.db, activityId, activity.ended_on === null, now());
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (activity.ended_on !== null) return activityClosed();
    if (!(await hasValidCsrf(request, session.csrfTokenHash, dependencies.sessionPepper))) {
      return csrfFailed();
    }

    const body = await request.json().catch(() => null);
    if (!isJsonObject(body)) return invalidSnapshot({ form: "Le formulaire est invalide." });
    if (Object.hasOwn(body, "accountId")) {
      return Response.json({ error: { code: "account_scope_forbidden" } }, { status: 400 });
    }
    const fields = await validateSnapshotInput(dependencies.db, body);
    if (Object.keys(fields).length > 0) return invalidSnapshot(fields);

    const input = body as unknown as ActivitySnapshotInput;
    const recordedAt = now();
    const observedOn = input.observedOn ?? isoDate(recordedAt);
    const normalized = await normalizeSnapshotInput(
      dependencies.db,
      input,
      observedOn,
      exchangeRateProvider,
      createBenefitId,
    ).catch(snapshotInputError);
    if ("error" in normalized) return invalidSnapshot(normalized.error);
    const snapshotId = createSnapshotId();
    await dependencies.db.batch([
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
          activityId,
          observedOn,
          recordedAt.toISOString(),
          input.jobTitle.trim(),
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
      ...normalized.benefits.map((benefit) =>
        dependencies.db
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
            recordedAt.toISOString(),
          ),
      ),
    ]);

    const snapshot = await loadSnapshot(dependencies.db, snapshotId);
    return Response.json({ snapshot }, { status: 201 });
  };
}

async function loadHistory(
  db: D1Database,
  activityId: string,
  isOpen: boolean,
  referenceDate: Date,
) {
  const [snapshotsResult, confirmationsResult, benefitsResult] = await Promise.all([
    db
      .prepare(
        `SELECT snapshot.id, snapshot.observed_on, snapshot.recorded_at,
                snapshot.job_title, snapshot.employment_relation,
                snapshot.organization_nature, snapshot.employment_country_code, snapshot.work_region_code,
                snapshot.fixed_compensation_minor, snapshot.variable_compensation_minor,
                snapshot.fixed_compensation_eur_minor,
                snapshot.variable_compensation_eur_minor,
                snapshot.total_compensation_fte_eur_minor,
                snapshot.exchange_rate_millionths, snapshot.exchange_rate_date,
                snapshot.exchange_rate_source,
                snapshot.work_ratio_basis_points, snapshot.weekly_minutes,
                snapshot.compensation_currency, snapshot.work_mode,
                snapshot.remote_days_per_week_scaled,
                sector.id AS sector_id, sector.label AS sector_label
         FROM situation_snapshot AS snapshot
         INNER JOIN taxonomy_category AS sector ON sector.id = snapshot.sector_category_id
         WHERE snapshot.activity_id = ?
         ORDER BY snapshot.observed_on DESC, snapshot.recorded_at DESC`,
      )
      .bind(activityId)
      .all<SnapshotRow>(),
    db
      .prepare(
        `SELECT id, confirmed_on, recorded_at FROM activity_confirmation
         WHERE activity_id = ? ORDER BY confirmed_on DESC, recorded_at DESC`,
      )
      .bind(activityId)
      .all<ConfirmationRow>(),
    loadBenefitsForActivity(db, activityId),
  ]);

  const snapshots = snapshotsResult.results.map((snapshot) =>
    toSnapshot(
      snapshot,
      benefitsResult.filter((benefit) => benefit.snapshot_id === snapshot.id),
    ),
  );
  const confirmations = confirmationsResult.results.map((confirmation) => ({
    id: confirmation.id,
    confirmedOn: confirmation.confirmed_on,
    recordedAt: confirmation.recorded_at,
  }));
  const lastUpdatedOn =
    [
      ...snapshots.map((snapshot) => snapshot.observedOn),
      ...confirmations.map((confirmation) => confirmation.confirmedOn),
    ].sort((left, right) => right.localeCompare(left))[0] ?? null;

  return Response.json({
    activityId,
    snapshots,
    confirmations,
    freshness: {
      lastUpdatedOn,
      status: deriveActivityFreshness({
        isOpen,
        asOf: isoDate(referenceDate),
        snapshots,
        confirmations,
      }),
    },
  });
}

async function loadSnapshot(db: D1Database, snapshotId: string) {
  const row = await db
    .prepare(
      `SELECT snapshot.id, snapshot.observed_on, snapshot.recorded_at,
              snapshot.job_title, snapshot.employment_relation,
              snapshot.organization_nature, snapshot.employment_country_code, snapshot.work_region_code,
              snapshot.fixed_compensation_minor, snapshot.variable_compensation_minor,
              snapshot.fixed_compensation_eur_minor,
              snapshot.variable_compensation_eur_minor,
              snapshot.total_compensation_fte_eur_minor,
              snapshot.exchange_rate_millionths, snapshot.exchange_rate_date,
              snapshot.exchange_rate_source,
              snapshot.work_ratio_basis_points, snapshot.weekly_minutes,
              snapshot.compensation_currency, snapshot.work_mode,
              snapshot.remote_days_per_week_scaled,
              sector.id AS sector_id, sector.label AS sector_label
       FROM situation_snapshot AS snapshot
       INNER JOIN taxonomy_category AS sector ON sector.id = snapshot.sector_category_id
       WHERE snapshot.id = ?`,
    )
    .bind(snapshotId)
    .first<SnapshotRow>();
  if (!row) return null;
  const benefits = await loadBenefitsForSnapshot(db, snapshotId);
  return toSnapshot(row, benefits);
}

function toSnapshot(row: SnapshotRow, benefits: BenefitRow[]) {
  return {
    id: row.id,
    observedOn: row.observed_on,
    recordedAt: row.recorded_at,
    jobTitle: row.job_title,
    employmentRelation: row.employment_relation,
    organizationNature: row.organization_nature,
    sector: { id: row.sector_id, label: row.sector_label },
    employmentCountryCode: row.employment_country_code,
    ...(row.work_region_code ? { workRegionCode: row.work_region_code } : {}),
    fixedCompensation: {
      amount: minorToAmount(row.fixed_compensation_minor, row.compensation_currency),
      minor: row.fixed_compensation_minor,
      currency: row.compensation_currency,
    },
    variableCompensation: {
      known: row.variable_compensation_minor !== null,
      amount:
        row.variable_compensation_minor === null
          ? null
          : minorToAmount(row.variable_compensation_minor, row.compensation_currency),
      minor: row.variable_compensation_minor,
      currency: row.compensation_currency,
    },
    conversion: {
      fixedEurMinor: row.fixed_compensation_eur_minor,
      variableEurMinor: row.variable_compensation_eur_minor,
      rateMillionths: row.exchange_rate_millionths,
      rateDate: row.exchange_rate_date,
      source: row.exchange_rate_source,
    },
    workSchedule: {
      workRatioPercent: row.work_ratio_basis_points / 100,
      weeklyHours: row.weekly_minutes / 60,
      fullTimeEquivalentEurMinor: row.total_compensation_fte_eur_minor,
      workMode: row.work_mode,
      remoteDaysPerWeek:
        row.remote_days_per_week_scaled === null ? null : row.remote_days_per_week_scaled / 10,
    },
    benefits: benefits.map(toBenefit),
    fixedCompensationEuros: row.fixed_compensation_eur_minor / 100,
    variableCompensationKnown: row.variable_compensation_eur_minor !== null,
    variableCompensationEuros:
      row.variable_compensation_eur_minor === null
        ? null
        : row.variable_compensation_eur_minor / 100,
    workRatioPercent: row.work_ratio_basis_points / 100,
    weeklyHours: row.weekly_minutes / 60,
    currency: row.compensation_currency,
  };
}

export function snapshotInputError(cause: unknown): { error: Record<string, string> } {
  if (cause instanceof RangeError && /benefit|employer share/i.test(cause.message)) {
    return {
      error: {
        benefits:
          "Vérifiez les avantages cochés. Indiquez un montant, une quantité ou une description pour chacun et une part employeur entre 0 et 100 %.",
      },
    };
  }
  return {
    error: {
      compensation:
        "Impossible de convertir le salaire. Vérifiez la devise, les montants et la date d’observation.",
    },
  };
}

export async function normalizeSnapshotInput(
  db: D1Database,
  input: ActivitySnapshotInput,
  observedOn: string,
  exchangeRateProvider: ExchangeRateProvider,
  createBenefitId: () => string,
) {
  const currency = input.compensationCurrency ?? "EUR";
  const fixedAmount = input.fixedCompensationAmount ?? input.fixedCompensationEuros;
  if (fixedAmount === undefined) throw new RangeError("Missing fixed compensation.");
  const variableAmount = input.variableCompensationAmount ?? input.variableCompensationEuros;
  const fixedMinor = amountToMinor(fixedAmount, currency);
  if (input.variableCompensationKnown && variableAmount === undefined) {
    throw new RangeError("Missing variable compensation.");
  }
  const variableMinor = input.variableCompensationKnown
    ? amountToMinor(variableAmount as number, currency)
    : null;
  const quote = await exchangeRateProvider({ currency, observedOn });
  if (
    quote.currency !== currency ||
    !Number.isSafeInteger(quote.rateMillionths) ||
    quote.rateMillionths <= 0 ||
    !isIsoDate(quote.rateDate) ||
    typeof quote.source !== "string" ||
    quote.source.length === 0
  ) {
    throw new RangeError("Invalid exchange rate quote.");
  }
  const schedule = deriveWorkSchedule({
    workRatioPercent: input.workRatioPercent,
    weeklyHours: input.weeklyHours,
  });
  const fixedEurMinor = convertMinorToEur(fixedMinor, quote.rateMillionths);
  const variableEurMinor =
    variableMinor === null ? null : convertMinorToEur(variableMinor, quote.rateMillionths);
  const perceivedTotalEurMinor =
    variableEurMinor === null ? fixedEurMinor : fixedEurMinor + variableEurMinor;
  const remoteDaysScaled =
    input.remoteDaysPerWeek == null ? null : remoteDaysToScaled(input.remoteDaysPerWeek);
  const inputs = (input.benefits ?? []).filter(
    (b) => remoteDaysScaled === null || b.categoryId !== "benefit_remote",
  );
  if (remoteDaysScaled !== null && remoteDaysScaled > 0)
    inputs.push({ categoryId: "benefit_remote", numericValue: remoteDaysScaled / 10 });
  const benefits = await normalizeBenefits(db, inputs, currency, createBenefitId);
  return {
    currency,
    fixedMinor,
    variableMinor,
    fixedEurMinor,
    variableEurMinor,
    fullTimeEquivalentEurMinor: fullTimeEquivalent(
      perceivedTotalEurMinor,
      schedule.workRatioBasisPoints,
    ),
    quote,
    schedule,
    remoteDaysScaled,
    benefits,
  };
}

async function normalizeBenefits(
  db: D1Database,
  inputs: BenefitInput[],
  defaultCurrency: string,
  createBenefitId: () => string,
): Promise<NormalizedBenefit[]> {
  const seen = new Set<string>();
  const normalized: NormalizedBenefit[] = [];
  for (const input of inputs) {
    if (
      !isJsonObject(input) ||
      typeof input.categoryId !== "string" ||
      seen.has(input.categoryId)
    ) {
      throw new RangeError("Invalid or duplicate benefit.");
    }
    seen.add(input.categoryId);
    const category = await db
      .prepare(
        `SELECT id, label, value_type, default_unit FROM taxonomy_category
         WHERE id = ? AND kind = 'benefit' AND active = 1`,
      )
      .bind(input.categoryId)
      .first<{ id: string; label: string; value_type: string; default_unit: string | null }>();
    if (!category) throw new RangeError("Unknown benefit.");

    const benefit: NormalizedBenefit = {
      id: createBenefitId(),
      categoryId: category.id,
      label: category.label,
      valueType: category.value_type,
      rawLabel: cleanOptionalText(input.rawLabel),
      numericValueScaled: null,
      scale: null,
      unit: category.default_unit,
      amountMinor: null,
      currency: null,
      textValue: null,
      employerShareBasisPoints: null,
    };
    if (category.value_type === "count" || category.value_type === "percentage") {
      if (typeof input.numericValue !== "number" || input.numericValue < 0) {
        throw new RangeError("Invalid numeric benefit.");
      }
      const scale = category.value_type === "percentage" ? 100 : 10;
      const scaled = input.numericValue * scale;
      if (!Number.isSafeInteger(scaled)) throw new RangeError("Invalid benefit precision.");
      if (category.value_type === "percentage" && input.numericValue > 100) {
        throw new RangeError("Invalid percentage benefit.");
      }
      benefit.numericValueScaled = scaled;
      benefit.scale = scale;
    } else if (category.value_type === "amount") {
      const currency = input.currency ?? defaultCurrency;
      if (typeof input.amount !== "number") throw new RangeError("Invalid amount benefit.");
      benefit.amountMinor = amountToMinor(input.amount, currency);
      benefit.currency = currency;
      if (input.employerSharePercent != null) {
        const basisPoints = input.employerSharePercent * 100;
        if (
          !Number.isInteger(basisPoints) ||
          input.employerSharePercent < 0 ||
          input.employerSharePercent > 100
        ) {
          throw new RangeError("Invalid employer share.");
        }
        benefit.employerShareBasisPoints = basisPoints;
      }
    } else if (category.value_type === "boolean") {
      if (typeof input.present !== "boolean") throw new RangeError("Invalid boolean benefit.");
      benefit.numericValueScaled = input.present ? 1 : 0;
      benefit.scale = 1;
      benefit.unit = "presence";
    } else if (category.value_type === "text") {
      const text = cleanOptionalText(input.textValue);
      if (!text) throw new RangeError("Invalid text benefit.");
      benefit.textValue = text;
    } else {
      throw new RangeError("Unsupported benefit type.");
    }
    normalized.push(benefit);
  }
  return normalized;
}

async function loadBenefitsForActivity(db: D1Database, activityId: string): Promise<BenefitRow[]> {
  const result = await db
    .prepare(
      `SELECT benefit.id, benefit.snapshot_id, benefit.category_id, category.label,
              category.value_type, benefit.raw_label, benefit.numeric_value_scaled,
              benefit.scale, benefit.unit, benefit.amount_minor, benefit.currency,
              benefit.text_value, benefit.employer_share_basis_points
       FROM snapshot_benefit AS benefit
       INNER JOIN taxonomy_category AS category ON category.id = benefit.category_id
       INNER JOIN situation_snapshot AS snapshot ON snapshot.id = benefit.snapshot_id
       WHERE snapshot.activity_id = ?
       ORDER BY category.sort_order, category.label`,
    )
    .bind(activityId)
    .all<BenefitRow>();
  return [...result.results];
}

async function loadBenefitsForSnapshot(db: D1Database, snapshotId: string): Promise<BenefitRow[]> {
  const result = await db
    .prepare(
      `SELECT benefit.id, benefit.snapshot_id, benefit.category_id, category.label,
              category.value_type, benefit.raw_label, benefit.numeric_value_scaled,
              benefit.scale, benefit.unit, benefit.amount_minor, benefit.currency,
              benefit.text_value, benefit.employer_share_basis_points
       FROM snapshot_benefit AS benefit
       INNER JOIN taxonomy_category AS category ON category.id = benefit.category_id
       WHERE benefit.snapshot_id = ?
       ORDER BY category.sort_order, category.label`,
    )
    .bind(snapshotId)
    .all<BenefitRow>();
  return [...result.results];
}

function toBenefit(row: BenefitRow) {
  return {
    id: row.id,
    categoryId: row.category_id,
    label: row.label,
    valueType: row.value_type,
    rawLabel: row.raw_label,
    numericValue:
      row.numeric_value_scaled === null || row.scale === null
        ? null
        : row.numeric_value_scaled / row.scale,
    amount:
      row.amount_minor === null || row.currency === null
        ? null
        : minorToAmount(row.amount_minor, row.currency),
    currency: row.currency,
    textValue: row.text_value,
    present:
      row.value_type === "boolean" && row.numeric_value_scaled !== null
        ? row.numeric_value_scaled === 1
        : null,
    employerSharePercent:
      row.employer_share_basis_points === null ? null : row.employer_share_basis_points / 100,
    unit: row.unit,
  };
}

function minorToAmount(minor: number, currency: string): number {
  if (currency === "JPY") return minor;
  return minor / 100;
}

function cleanOptionalText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned.length > 0 ? cleaned : null;
}

async function validateSnapshotInput(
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
  if (typeof input.jobTitle !== "string" || input.jobTitle.trim().length === 0) {
    fields.jobTitle = "Indiquez votre intitulé de poste.";
  }
  if (!validRegion(input.employmentCountryCode, input.workRegionCode))
    fields.workRegionCode = "Choisissez une région française valide.";
  if (!isCountryCode(input.employmentCountryCode)) {
    fields.employmentCountryCode = "Indiquez un code pays à deux lettres.";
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
  if (input.workMode != null && !WORK_MODES.has(String(input.workMode))) {
    fields.workMode = "Choisissez une organisation du travail valide.";
  }
  if (input.remoteDaysPerWeek != null) {
    try {
      const scaled = remoteDaysToScaled(Number(input.remoteDaysPerWeek));
      if (
        (input.workMode === "onsite" && scaled !== 0) ||
        (input.workMode === "hybrid" && (scaled <= 0 || scaled >= 50)) ||
        (input.workMode === "full_remote" && scaled !== 50)
      ) {
        fields.remoteDaysPerWeek = "Les jours de télétravail ne correspondent pas au mode choisi.";
      }
    } catch {
      fields.remoteDaysPerWeek = "Indiquez entre zéro et cinq jours, par demi-journée.";
    }
  }
  if (input.benefits != null && !Array.isArray(input.benefits)) {
    fields.benefits = "Les avantages sont invalides.";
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

async function resolveSession(
  request: Request,
  dependencies: ActivityHistoryDependencies,
  now: () => Date,
) {
  const token = parseCookies(request.headers.get("cookie")).get("__Host-alumni_session");
  if (!token) return null;
  return authenticateSession(
    new SessionRepository(dependencies.db),
    token,
    dependencies.sessionPepper,
    now(),
  );
}

async function hasValidCsrf(
  request: Request,
  expectedHash: string | null,
  pepper: string,
): Promise<boolean> {
  const cookies = parseCookies(request.headers.get("cookie"));
  const csrfToken = cookies.get("__Host-alumni_csrf");
  return Boolean(
    request.headers.get("origin") === new URL(request.url).origin &&
    csrfToken &&
    csrfToken === request.headers.get("x-csrf-token") &&
    expectedHash &&
    (await hashOpaqueToken(csrfToken, pepper)) === expectedHash,
  );
}

function activityIdFromUrl(url: string): string | null {
  const match = new URL(url).pathname.match(/^\/api\/activities\/([^/]+)\/snapshots$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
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

function invalidSnapshot(fields: Record<string, string>): Response {
  return Response.json({ error: { code: "invalid_snapshot", fields } }, { status: 422 });
}

function unauthorized(): Response {
  return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
}

function notFound(): Response {
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

function activityClosed(): Response {
  return Response.json({ error: { code: "activity_closed" } }, { status: 409 });
}

function csrfFailed(): Response {
  return Response.json({ error: { code: "csrf_failed" } }, { status: 403 });
}
