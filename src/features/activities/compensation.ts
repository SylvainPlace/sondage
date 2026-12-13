const MINOR_UNITS: Readonly<Record<string, number>> = {
  AUD: 2,
  CAD: 2,
  CHF: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
  USD: 2,
};

const FULL_TIME_WEEKLY_MINUTES = 35 * 60;

interface WorkScheduleInput {
  workRatioPercent?: number | null;
  weeklyHours?: number | null;
}

export interface WorkSchedule {
  workRatioBasisPoints: number;
  weeklyMinutes: number;
}

export function amountToMinor(amount: number, currency: string): number {
  const decimals = MINOR_UNITS[currency];
  if (decimals === undefined) throw new RangeError("Unsupported currency.");
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError("Invalid amount.");
  const factor = 10 ** decimals;
  const minor = amount * factor;
  if (!Number.isSafeInteger(minor)) {
    throw new RangeError("Amount does not match the currency minor unit.");
  }
  return minor;
}

export function convertMinorToEur(amountMinor: number, rateMillionths: number): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError("Invalid amount in minor units.");
  }
  if (!Number.isSafeInteger(rateMillionths) || rateMillionths <= 0) {
    throw new RangeError("Invalid exchange rate.");
  }
  return Math.round((amountMinor * rateMillionths) / 1_000_000);
}

export function fullTimeEquivalent(
  perceivedEurMinor: number,
  workRatioBasisPoints: number,
): number {
  if (!Number.isSafeInteger(perceivedEurMinor) || perceivedEurMinor < 0) {
    throw new RangeError("Invalid compensation.");
  }
  if (
    !Number.isInteger(workRatioBasisPoints) ||
    workRatioBasisPoints < 1 ||
    workRatioBasisPoints > 10_000
  ) {
    throw new RangeError("Invalid work ratio.");
  }
  return Math.round((perceivedEurMinor * 10_000) / workRatioBasisPoints);
}

export function deriveWorkSchedule(input: WorkScheduleInput): WorkSchedule {
  const ratio =
    input.workRatioPercent == null ? null : percentToBasisPoints(input.workRatioPercent);
  const weeklyMinutes = input.weeklyHours == null ? null : hoursToMinutes(input.weeklyHours);
  const ratioFromHours =
    weeklyMinutes === null
      ? null
      : Math.min(10_000, Math.round((weeklyMinutes * 10_000) / FULL_TIME_WEEKLY_MINUTES));

  if (
    ratio !== null &&
    ratio < 10_000 &&
    weeklyMinutes !== null &&
    weeklyMinutes >= FULL_TIME_WEEKLY_MINUTES
  ) {
    throw new RangeError("Work ratio and weekly hours are inconsistent.");
  }

  const workRatioBasisPoints = ratio ?? ratioFromHours ?? 10_000;
  const resolvedWeeklyMinutes =
    weeklyMinutes ?? Math.round((FULL_TIME_WEEKLY_MINUTES * workRatioBasisPoints) / 10_000);
  if (workRatioBasisPoints < 1 || workRatioBasisPoints > 10_000) {
    throw new RangeError("Invalid work ratio.");
  }
  return { workRatioBasisPoints, weeklyMinutes: resolvedWeeklyMinutes };
}

export function remoteDaysToScaled(remoteDaysPerWeek: number): number {
  if (!Number.isFinite(remoteDaysPerWeek) || remoteDaysPerWeek < 0 || remoteDaysPerWeek > 5) {
    throw new RangeError("Invalid remote days per week.");
  }
  const scaled = remoteDaysPerWeek * 10;
  if (!Number.isInteger(scaled) || scaled % 5 !== 0) {
    throw new RangeError("Remote days must use half-day increments.");
  }
  return scaled;
}

function percentToBasisPoints(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
    throw new RangeError("Invalid work ratio.");
  }
  const basisPoints = Math.round(percent * 100);
  if (basisPoints / 100 !== percent) throw new RangeError("Invalid work ratio precision.");
  return basisPoints;
}

function hoursToMinutes(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0 || hours > 168) {
    throw new RangeError("Invalid weekly hours.");
  }
  const minutes = hours * 60;
  if (!Number.isInteger(minutes)) throw new RangeError("Invalid weekly hours precision.");
  return minutes;
}
