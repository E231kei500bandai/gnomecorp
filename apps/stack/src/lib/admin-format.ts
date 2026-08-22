/**
 * Shared formatting helpers for the admin panel's list pages. Each admin page used to
 * hand-roll its own date slicing, its own "all + options" select list, and its own
 * filter-state object for pagination links. These are the single source for all three.
 */

/**
 * Format a timestamp for the admin console. Always UTC (the panel shows live money
 * state, so a stable zone matters more than viewer-local time) at the requested
 * precision. Accepts a Date or an ISO string.
 *  - "date"     → 2026-06-13
 *  - "minute"   → 2026-06-13 15:20
 *  - "datetime" → 2026-06-13 15:20:25
 */
export function formatAdminDate(value: Date | string, precision: "date" | "minute" | "datetime" = "minute"): string {
  const iso = (typeof value === "string" ? new Date(value) : value).toISOString();
  if (precision === "date") return iso.slice(0, 10);
  if (precision === "datetime") return iso.slice(0, 19).replace("T", " ");
  return iso.slice(0, 16).replace("T", " ");
}

/**
 * Build options for a filter `<select>`: a leading "all" sentinel (empty value) plus
 * one option per value. Pass a labelFn to derive a display label (defaults to the
 * raw value).
 */
export function selectOptions(
  values: readonly string[],
  allLabel: string,
  labelFn: (v: string) => string = (v) => v,
): { value: string; label: string }[] {
  return [{ value: "", label: allLabel }, ...values.map((v) => ({ value: v, label: labelFn(v) }))];
}

/**
 * Pick the active (truthy) filter params out of searchParams, for threading through
 * pagination links and row hrefs. Drops empty/undefined keys so the URL stays clean.
 */
export function filterState(
  sp: Record<string, string | undefined>,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = sp[k];
    if (v) out[k] = v;
  }
  return out;
}
