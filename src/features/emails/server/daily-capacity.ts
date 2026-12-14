// Evaluate inside the write so concurrent reservations share the daily limit.
// Count code attempts even when the delivery result is uncertain.
export const dailyCapacitySql = `(
 SELECT provider_daily_limit
 - (SELECT COUNT(*) FROM verification_challenge WHERE requested_at >= ?)
 - (SELECT COUNT(*) FROM email_job WHERE
     (status='sent' AND sent_at >= ?) OR status='sending')
 FROM email_configuration WHERE id=1
) > 0`;

export function utcDayStart(now: Date) {
  return now.toISOString().slice(0, 10) + "T00:00:00.000Z";
}
