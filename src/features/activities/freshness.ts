import { addUtcMonthsClamped } from "@/lib/security/session-time";

export type ActivityFreshness = "recent" | "needs_confirmation" | "historical";

export interface ActivitySnapshotForFreshness {
  observedOn?: string | null;
}

export interface ActivityConfirmationForFreshness {
  confirmedOn?: string | null;
}

export interface ActivityFreshnessInput {
  isOpen: boolean;
  asOf: string;
  snapshots?: readonly ActivitySnapshotForFreshness[];
  confirmations?: readonly ActivityConfirmationForFreshness[];
}

/**
 * Derives freshness from the latest valid snapshot or confirmation date.
 * Missing/invalid event dates are ignored; no valid event, an invalid reference
 * date, and closed activities conservatively produce `historical`.
 */
export function deriveActivityFreshness(input: ActivityFreshnessInput): ActivityFreshness {
  if (!input.isOpen) return "historical";

  const referenceDate = parseIsoDate(input.asOf);
  if (!referenceDate) return "historical";

  const eventDates = [
    ...(input.snapshots ?? []).map((snapshot) => snapshot.observedOn),
    ...(input.confirmations ?? []).map((confirmation) => confirmation.confirmedOn),
  ]
    .map((date) => (date ? parseIsoDate(date) : null))
    .filter((date): date is Date => date !== null);
  const latestEventDate = eventDates.reduce<Date | null>(
    (latest, date) => (latest === null || date > latest ? date : latest),
    null,
  );

  if (!latestEventDate) return "historical";
  if (referenceDate <= addUtcMonthsClamped(latestEventDate, 12)) return "recent";
  if (referenceDate <= addUtcMonthsClamped(latestEventDate, 36)) {
    return "needs_confirmation";
  }
  return "historical";
}

function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return date.toISOString().slice(0, 10) === value ? date : null;
}
