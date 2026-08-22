/**
 * Viewer-local time targeting. A campaign may restrict delivery to an hour
 * window in the VIEWER's local timezone (e.g. 18:00-01:00 "evenings, anywhere")
 * and/or to an absolute recurring window in a fixed advertiser timezone (e.g.
 * an event at 20:00 AEST). All hour math is done with hourCycle h23 to avoid the
 * "24:00" pitfall, and an unknown/invalid timezone makes a windowed campaign
 * ineligible rather than guessing.
 */

/** Validate an IANA timezone string without throwing. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    // Throws RangeError on an unknown zone.
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Hour 0-23 of `at` in the given IANA timezone, or null if the tz is invalid. */
export function localHourIn(tz: string, at: Date): number | null {
  if (!isValidTimeZone(tz)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const hourPart = parts.find((p) => p.type === "hour")?.value;
  if (hourPart === undefined) return null;
  const h = Number(hourPart);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : null;
}

/**
 * Does `hour` fall in [start, end)? Supports wrap-around windows (start > end,
 * e.g. 20 -> 2 means 20,21,22,23,0,1). A window where start === end is rejected
 * at input time and treated here as never matching.
 */
export function hourInWindow(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end; // wrap past midnight
}
