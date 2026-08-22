/**
 * Station time.
 *
 * Two clocks exist and confusing them is the classic radio-automation bug. The LOG
 * is keyed in UTC, because absolute instants are what every listener computes their
 * position against. The GRID is read in the station's declared timezone, because
 * "the breakfast show runs at 7am" means local 7am.
 *
 * The station timezone should be a zone without daylight saving. A DST zone gives one
 * 23 hour day and one 25 hour day a year, and at exactly that moment the grid lookup,
 * the compiler's hour boundary and daypart evaluation all disagree. The compiler is
 * still written to survive it, and there is a test for the transition, because a
 * second station later will not necessarily be so lucky.
 */

const MS_PER_HOUR = 3_600_000;

/** Items per hour that `seq` reserves. An hour of 20 second idents is 180. */
export const SEQ_STRIDE = 1000n;

/** "2026-08-03T14" for any instant, always UTC. */
export function hourKeyOf(at: Date): string {
  return at.toISOString().slice(0, 13);
}

/** The instant an hour key starts. Throws on a malformed key rather than guessing. */
export function hourKeyStart(hourKey: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(hourKey)) {
    throw new Error(`radio: malformed hourKey: ${hourKey}`);
  }
  const at = new Date(`${hourKey}:00:00.000Z`);
  if (Number.isNaN(at.getTime())) throw new Error(`radio: unparseable hourKey: ${hourKey}`);
  return at;
}

/** The hour key `n` hours after this one. Negative walks backwards. */
export function addHours(hourKey: string, n: number): string {
  return hourKeyOf(new Date(hourKeyStart(hourKey).getTime() + n * MS_PER_HOUR));
}

/** Whole hours from the Unix epoch to the start of this hour key. */
export function hourIndex(hourKey: string): number {
  return Math.floor(hourKeyStart(hourKey).getTime() / MS_PER_HOUR);
}

/**
 * The log sequence number for a position.
 *
 * This is a PURE FUNCTION of (hourKey, ordinal) and never a counter. Recompiling an
 * hour that ends up with a different number of items must not collide with the next
 * hour and must not renumber anything downstream: Spin rows, request playback
 * records and the client's fill requests all reference seq, and a counter would
 * silently repoint them at different audio.
 */
export function seqFor(hourKey: string, ordinal: number): bigint {
  if (!Number.isInteger(ordinal) || ordinal < 0) {
    throw new Error(`radio: ordinal must be a non-negative integer, got ${ordinal}`);
  }
  if (BigInt(ordinal) >= SEQ_STRIDE) {
    throw new Error(`radio: ordinal ${ordinal} exceeds the per-hour stride of ${SEQ_STRIDE}`);
  }
  return BigInt(hourIndex(hourKey)) * SEQ_STRIDE + BigInt(ordinal);
}

/** Inverse of seqFor, for reading a seq off a client request. */
export function seqParts(seq: bigint): { hourKey: string; ordinal: number } {
  const idx = seq / SEQ_STRIDE;
  const ordinal = Number(seq % SEQ_STRIDE);
  return { hourKey: hourKeyOf(new Date(Number(idx) * MS_PER_HOUR)), ordinal };
}

/**
 * Day of week (0 = Sunday) and hour (0-23) in the station's timezone.
 *
 * Uses Intl rather than date arithmetic so the zone database does the work, and
 * hourCycle h23 so midnight is 0 rather than the 24 that h24 produces. Same approach
 * as apps/pay/src/lib/ads/daypart.ts, which this deliberately mirrors.
 */
export function stationDowHour(timezone: string, at: Date): { dow: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);

  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  const hourText = parts.find((p) => p.type === "hour")?.value ?? "0";
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday);
  const hour = Number(hourText);

  if (dow < 0 || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error(`radio: could not read station time in ${timezone}`);
  }
  return { dow, hour };
}

/** Validate a timezone without throwing, so a bad station config fails loudly once. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Does `hour` fall in [start, end)? Supports a window that wraps past midnight, so
 * 20 to 2 means 20, 21, 22, 23, 0, 1. A window where start equals end never matches,
 * because "all day" is expressed by leaving the daypart unset.
 */
export function hourInWindow(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}
