import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { allPeriod, monthKey, monthPeriod, quarterPeriod, yearPeriod, type Period } from "@/lib/period";

/**
 * Turns a reporting selector into concrete query bounds plus a day axis.
 *
 * Every whisper read was once a rolling `lastUtcDays(n)` anchored to Date.now() with
 * no upper bound, so a figure could not be attributed to a period. Bounds are now
 * half-open [start, end) in UTC, so consecutive periods partition the corpus exactly.
 *
 * The selector grammar, all URL-safe and all round-tripping:
 *
 *   all                     inception to now
 *   2026-07                 a calendar month
 *   2026-Q3                 a calendar quarter
 *   2026                    a calendar year
 *   mtd | qtd | ytd         period to date, ending now
 *   last7 | last30 | lastN  a rolling window of N days ending now
 *   2026-07-01..2026-07-15  an arbitrary inclusive day range
 *
 * The old picker offered three fixed rolling windows and nothing else, which is why
 * "changing between a couple of fixed date periods" was the whole interaction.
 *
 * `start` and `end` are always concrete Dates, even for "all", so every query
 * carries both bounds and there is no unbounded read anywhere in the area.
 */

const DAY_MS = 86_400_000;
const MAX_AXIS_POINTS = 400;

export type Grain = "day" | "week" | "month";

export interface WhisperWindow {
  period: Period;
  start: Date; // inclusive
  end: Date; // EXCLUSIVE
  /** Bucket keys across the window, oldest first. Day keys at day grain, ISO week
   *  starts at week grain, month keys at month grain. */
  days: string[];
  /** How `days` is bucketed. A long window buckets rather than truncating: the old
   *  code capped the axis at 400 points and silently dropped everything beyond. */
  grain: Grain;
  /** Calendar length of the period, so a prior window can be derived for any kind
   *  rather than only for months. */
  lengthDays: number;
  /** Days of the period that have actually elapsed. Equals lengthDays once closed. */
  elapsedDays: number;
  partial: boolean; // still open, so totals will move
  empty: boolean; // lies entirely outside the corpus
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** First posting we hold, which is where "all time" starts. Null on an empty mirror. */
export async function getInception(): Promise<Date | null> {
  const row = await prisma.whisperTxn.findFirst({ orderBy: { settledAt: "asc" }, select: { settledAt: true } });
  return row?.settledAt ?? null;
}

/**
 * The months the corpus actually covers, newest first. The picker is built from this
 * rather than a fixed list, because the old day buttons all returned the same rows
 * once the window exceeded the history.
 */
export async function availableMonths(): Promise<string[]> {
  const [first, last] = await Promise.all([
    prisma.whisperTxn.findFirst({ orderBy: { settledAt: "asc" }, select: { settledAt: true } }),
    prisma.whisperTxn.findFirst({ orderBy: { settledAt: "desc" }, select: { settledAt: true } }),
  ]);
  if (!first || !last) return [];

  const out: string[] = [];
  const cursor = new Date(Date.UTC(last.settledAt.getUTCFullYear(), last.settledAt.getUTCMonth(), 1));
  const floor = new Date(Date.UTC(first.settledAt.getUTCFullYear(), first.settledAt.getUTCMonth(), 1));
  while (cursor >= floor) {
    out.push(monthKey(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return out;
}

const RANGE_RE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;
const LAST_RE = /^last(\d{1,4})$/;

/** A selector that is not a calendar period still needs a Period-shaped label and
 *  key so every surface can render and round-trip it uniformly. */
function syntheticPeriod(key: string, label: string, start: Date, end: Date): Period {
  return { kind: "all", key, label, start, end };
}

/**
 * Parse a selector into a Period. Unknown input falls back to the whole corpus
 * rather than to a rolling window, so a hand-edited URL degrades to something
 * complete rather than to something arbitrary.
 */
function parseSelector(input: string | undefined, now: Date): Period | null {
  const s = (input ?? "").trim();
  if (!s || s === "all") return null; // null means "all", resolved against inception

  // Month must be validated, not merely shaped: Date.UTC rolls 2026-13 forward into
  // January 2027 without complaint, so an unparseable selector would silently become
  // a real but wrong window.
  const month = /^(\d{4})-(\d{2})$/.exec(s);
  if (month) {
    const m = Number(month[2]);
    return m >= 1 && m <= 12 ? monthPeriod(s) : null;
  }
  if (/^\d{4}-Q[1-4]$/.test(s)) return quarterPeriod(s);
  if (/^\d{4}$/.test(s)) return yearPeriod(s);

  const range = RANGE_RE.exec(s);
  if (range) {
    const from = Date.parse(`${range[1]}T00:00:00.000Z`);
    const to = Date.parse(`${range[2]}T00:00:00.000Z`);
    if (Number.isNaN(from) || Number.isNaN(to) || to < from) return null;
    // `to` is inclusive of its whole day.
    return syntheticPeriod(s, `${range[1]} to ${range[2]}`, new Date(from), new Date(to + DAY_MS));
  }

  const last = LAST_RE.exec(s);
  if (last) {
    const n = Math.max(1, Math.min(3650, Number(last[1])));
    const end = new Date(utcMidnight(now).getTime() + DAY_MS);
    return syntheticPeriod(s, `Last ${n} days`, new Date(end.getTime() - n * DAY_MS), end);
  }

  const end = new Date(utcMidnight(now).getTime() + DAY_MS);
  if (s === "mtd") return syntheticPeriod(s, "Month to date", new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end);
  if (s === "qtd") {
    const q = Math.floor(now.getUTCMonth() / 3) * 3;
    return syntheticPeriod(s, "Quarter to date", new Date(Date.UTC(now.getUTCFullYear(), q, 1)), end);
  }
  if (s === "ytd") return syntheticPeriod(s, "Year to date", new Date(Date.UTC(now.getUTCFullYear(), 0, 1)), end);

  return null;
}

/** ISO week start (Monday) for a UTC date, as a day key. */
function weekStart(d: Date): string {
  const x = utcMidnight(d);
  const dow = (x.getUTCDay() + 6) % 7; // Monday = 0
  return dayKey(new Date(x.getTime() - dow * DAY_MS));
}

/**
 * Build the bucket axis. A window longer than MAX_AXIS_POINTS days buckets up to
 * week and then month rather than truncating: the previous implementation stopped
 * emitting after 400 days, so an all-time axis silently ended mid-corpus.
 */
function buildAxis(from: Date, toExclusive: Date): { days: string[]; grain: Grain } {
  const span = Math.max(1, Math.round((toExclusive.getTime() - from.getTime()) / DAY_MS));
  const grain: Grain = span <= MAX_AXIS_POINTS ? "day" : span <= MAX_AXIS_POINTS * 7 ? "week" : "month";

  const keys: string[] = [];
  const seen = new Set<string>();
  const cursor = utcMidnight(from);
  while (cursor < toExclusive) {
    const key = grain === "day" ? dayKey(cursor) : grain === "week" ? weekStart(cursor) : dayKey(cursor).slice(0, 7);
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
    cursor.setTime(cursor.getTime() + DAY_MS);
  }
  return { days: keys, grain };
}

/**
 * Resolve a selector against the corpus. `inception` bounds "all" below; `now`
 * bounds the axis above so an open period does not draw empty future buckets.
 * Query bounds are NOT clamped to now: the period's own end is the honest exclusive
 * bound, and no posting settles in the future.
 */
export function resolveWindow(input: string | undefined, inception: Date | null, now: Date = new Date()): WhisperWindow {
  const parsed = inception === null ? null : parseSelector(input, now);
  const period = parsed ?? allPeriod();

  const start = period.start ?? inception ?? new Date(0);
  const end = period.end ?? new Date(utcMidnight(now).getTime() + DAY_MS);

  const axisFrom = inception && inception > start ? inception : start;
  const axisTo = new Date(Math.min(end.getTime(), utcMidnight(now).getTime() + DAY_MS));
  const { days, grain } = axisTo > axisFrom ? buildAxis(axisFrom, axisTo) : { days: [] as string[], grain: "day" as Grain };

  const lengthDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS));
  const elapsedMs = Math.min(end.getTime(), now.getTime()) - start.getTime();
  const elapsedDays = Math.max(0, Math.ceil(elapsedMs / DAY_MS));

  return {
    period: parsed ? period : { ...period, start, end },
    start,
    end,
    days,
    grain,
    lengthDays,
    elapsedDays,
    partial: end > now,
    empty: days.length === 0,
  };
}

export type PriorMode = "aligned" | "elapsed";

/**
 * The window immediately before this one, shifted back by its own calendar length.
 *
 * Works for every selector, not only months: priorPeriod could only shift a month
 * key, so a quarter, a year, a rolling window and a custom range all rendered with
 * no comparison at all.
 *
 * `elapsed` truncates the prior at the current window's elapsed length, which is the
 * only honest comparison while a period is open. A 27-day July against a full 30-day
 * June understates every delta by construction, and that is what the surfaces do
 * today. Returns null where no comparable prior exists: "all time" has none, and
 * neither does a window entirely before the first posting.
 */
export function priorWindow(
  w: WhisperWindow,
  inception: Date | null,
  mode: PriorMode = "elapsed",
  now: Date = new Date(),
): WhisperWindow | null {
  if (!inception) return null;
  if (w.period.key === "all") return null;

  const priorEndFull = w.start;
  const priorStart = new Date(w.start.getTime() - w.lengthDays * DAY_MS);
  if (priorEndFull <= inception) return null;

  const priorEnd =
    mode === "elapsed" && w.partial
      ? new Date(Math.min(priorEndFull.getTime(), priorStart.getTime() + w.elapsedDays * DAY_MS))
      : priorEndFull;

  const axisTo = new Date(Math.min(priorEnd.getTime(), utcMidnight(now).getTime() + DAY_MS));
  const axisFrom = inception > priorStart ? inception : priorStart;
  const { days, grain } = axisTo > axisFrom ? buildAxis(axisFrom, axisTo) : { days: [] as string[], grain: "day" as Grain };

  const lengthDays = Math.max(1, Math.round((priorEnd.getTime() - priorStart.getTime()) / DAY_MS));
  const label = priorLabel(w);

  return {
    period: { kind: "all", key: `prior:${w.period.key}`, label, start: priorStart, end: priorEnd },
    start: priorStart,
    end: priorEnd,
    days,
    grain,
    lengthDays,
    elapsedDays: lengthDays,
    partial: false,
    empty: days.length === 0,
  };
}

/** What the comparison is against, said plainly, because "vs prior" on a truncated
 *  window is a different claim from "vs prior" on a closed one. */
function priorLabel(w: WhisperWindow): string {
  if (w.period.kind === "month") {
    const [y, m] = w.period.key.split("-").map(Number);
    if (Number.isFinite(y) && Number.isFinite(m)) return monthPeriod(monthKey(new Date(Date.UTC(y, m - 2, 1)))).label;
  }
  return w.partial ? `prior ${w.elapsedDays}d` : `prior ${w.lengthDays}d`;
}

/** Percent change against a prior figure. Null when the base is zero, where a
 *  percentage is undefined rather than infinite. */
export function deltaPct(current: string, prior: string): string | null {
  const c = Number(current);
  const p = Number(prior);
  if (!Number.isFinite(c) || !Number.isFinite(p) || p === 0) return null;
  const pct = ((c - p) / Math.abs(p)) * 100;
  if (!Number.isFinite(pct)) return null;
  const r = Math.round(pct * 10) / 10;
  return `${r > 0 ? "+" : ""}${r}%`;
}

/** Everything a whisper page needs for its header: the resolved window, the prior
 *  for comparison, and the months the picker should offer. */
export async function whisperPageWindow(
  input: string | undefined | { period?: string; from?: string; to?: string },
): Promise<{ window: WhisperWindow; months: string[]; prior: WhisperWindow | null }> {
  const [inception, months] = await Promise.all([getInception(), availableMonths()]);

  // The range control posts `from` and `to` as separate fields because that is what
  // two date inputs in a GET form produce. Compose them into the range selector so
  // there is still exactly one thing that parses a window.
  let selector: string | undefined;
  if (typeof input === "string" || input === undefined) selector = input;
  else if (input.from && input.to) selector = `${input.from}..${input.to}`;
  else selector = input.period;

  const window = resolveWindow(selector, inception);
  return { window, months, prior: priorWindow(window, inception) };
}
