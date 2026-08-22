/**
 * Reporting periods for the financial statements.
 *
 * Boundaries are UTC and HALF-OPEN: [start, end). A month's `end` is the first
 * instant of the next month, so balances "as of period-end" reconstruct all
 * postings with `createdAt < end` (no midnight double-count) and flows sum
 * postings with `start <= createdAt < end`. `all` spans inception -> now
 * (start = end = null). Pure + synchronous so it unit-tests without a DB; the
 * DB-backed month enumeration lives in financials.ts (availableMonths).
 */

export type PeriodKind = "month" | "quarter" | "year" | "all";

export interface Period {
  kind: PeriodKind;
  key: string; // "2026-06" | "2026-Q2" | "2026" | "all"
  label: string; // "June 2026" | "Q2 2026" | "2026" | "All time"
  start: Date | null; // inclusive lower bound; null = from inception
  end: Date | null; // EXCLUSIVE upper bound; null = up to now
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "YYYY-MM" for a date, in UTC. */
export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The current UTC month key, e.g. "2026-07". */
export function currentMonthKey(): string {
  return monthKey(new Date());
}

export function monthPeriod(key: string): Period {
  const [y, m] = key.split("-").map(Number); // m is 1-12
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));
  return { kind: "month", key, label: `${MONTHS[m - 1]} ${y}`, start, end };
}

export function quarterPeriod(key: string): Period {
  const [yStr, qStr] = key.split("-Q");
  const y = Number(yStr);
  const q = Number(qStr); // 1-4
  const startMonth = (q - 1) * 3;
  const start = new Date(Date.UTC(y, startMonth, 1));
  const end = new Date(Date.UTC(y, startMonth + 3, 1));
  return { kind: "quarter", key, label: `Q${q} ${y}`, start, end };
}

export function yearPeriod(key: string): Period {
  const y = Number(key);
  return {
    kind: "year",
    key,
    label: `${y}`,
    start: new Date(Date.UTC(y, 0, 1)),
    end: new Date(Date.UTC(y + 1, 0, 1)),
  };
}

export function allPeriod(): Period {
  return { kind: "all", key: "all", label: "All time", start: null, end: null };
}

/**
 * Parse a period selector (from a query string) into a Period. Recognizes
 * "all", "YYYY-MM", "YYYY-Qn", "YYYY"; anything else (incl. undefined) falls
 * back to the current month, the natural default for ongoing monthly reporting.
 */
export function resolvePeriod(input?: string | null): Period {
  const s = (input ?? "").trim();
  if (s === "all") return allPeriod();
  if (/^\d{4}-Q[1-4]$/.test(s)) return quarterPeriod(s);
  if (/^\d{4}-\d{2}$/.test(s)) return monthPeriod(s);
  if (/^\d{4}$/.test(s)) return yearPeriod(s);
  return monthPeriod(currentMonthKey());
}

/** Human "as of <period end>" label. Current period reads "as of now". */
export function asOfLabel(p: Period): string {
  if (p.end === null) return "as of now";
  // period.end is exclusive (first instant of the next period); the balance
  // sheet is as of the LAST instant of the period, i.e. one day earlier.
  const last = new Date(p.end.getTime() - 86_400_000);
  const d = String(last.getUTCDate()).padStart(2, "0");
  return `as of ${d} ${MONTHS[last.getUTCMonth()]} ${last.getUTCFullYear()}`;
}
