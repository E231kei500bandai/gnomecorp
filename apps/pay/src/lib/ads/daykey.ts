/**
 * Time-bucket keys. `dayKey` follows ADS_DAY_TZ (the daily-budget reset zone);
 * `hourKey` and the frequency-cap day boundary are UTC. All are string keys so
 * they compare and store trivially.
 */

/** "YYYY-MM-DD" for `at` in the given IANA timezone. */
export function dayKeyInTz(tz: string, at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/** "YYYY-MM-DDTHH" in UTC (the payout batching bucket). */
export function hourKeyUtc(at: Date): string {
  return at.toISOString().slice(0, 13);
}

/** "YYYY-MM-DD" in UTC. */
export function dayKeyUtc(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Start-of-UTC-day instant for `at` (frequency-cap window boundary). */
export function utcDayStart(at: Date): Date {
  return new Date(at.toISOString().slice(0, 10) + "T00:00:00.000Z");
}
