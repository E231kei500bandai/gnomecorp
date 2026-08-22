import "@/lib/server-guard";

/**
 * The shared grammar every whisper row set speaks.
 *
 * The Ledger got filters, sort, clamped paging, grouping, drill and an uncapped
 * export; the other six surfaces got a static table. That asymmetry is the whole of
 * the owner's complaint, and it exists because the machinery was written into
 * journal-data.ts rather than beside it. This module is that machinery with the
 * WhisperTxn assumptions removed, so a surface declares its columns and its sorts
 * and inherits the rest.
 *
 * Deliberately NOT a query compiler. The useful cuts on this corpus are enumerable
 * and are enumerated by each surface; a general engine would buy a class of question
 * nobody asks and a class of blowup everybody hits.
 */

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 500;

export type SortDir = "asc" | "desc";

export interface RowSetQuery {
  /** Free text, matched however the surface decides. Empty is never sent to SQL:
   *  a blank filter that reaches the query is both a full scan and, on a nullable
   *  column, a silent exclusion of every null row. */
  q?: string;
  sort?: string;
  dir?: string;
  page?: number;
  pageSize?: number;
  /** Rows below this absolute value are folded into the tail rather than dropped. */
  minAbs?: string;
}

export interface Resolved {
  q: string;
  sort: string;
  dir: SortDir;
  page: number;
  pageSize: number;
  minAbs: number;
}

/**
 * Validate a query against a surface's own whitelist. An unknown sort silently
 * falls back rather than erroring, matching the posture everywhere else in the
 * admin: a hand-edited URL should degrade, not 500.
 */
export function resolveQuery(q: RowSetQuery, sorts: readonly string[], defaultSort: string): Resolved {
  const sort = sorts.includes(q.sort ?? "") ? q.sort! : defaultSort;
  const dir: SortDir = q.dir === "asc" ? "asc" : "desc";
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, q.pageSize ?? DEFAULT_PAGE_SIZE));
  const minAbs = Number(q.minAbs);
  return {
    q: (q.q ?? "").trim(),
    sort,
    dir,
    page: Math.max(1, Math.floor(q.page ?? 1)),
    pageSize,
    minAbs: Number.isFinite(minAbs) && minAbs > 0 ? minAbs : 0,
  };
}

/** Count first, derive the page count, then clamp. Without this a hand-typed page
 *  number renders an empty table with a live Prev link. */
export function clampPage(page: number, total: number, pageSize: number): { page: number; totalPages: number; skip: number } {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clamped = Math.min(Math.max(1, page), totalPages);
  return { page: clamped, totalPages, skip: (clamped - 1) * pageSize };
}

/**
 * LIKE metacharacters are literal in a user's search box. Prisma `contains` compiles
 * to LIKE and does not escape its argument, and prod carries 152 counterparty values
 * with an underscore and 41 with a percent, so an unescaped needle over-matches
 * silently.
 */
export function likeLiteral(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}
export const containsPattern = (s: string) => `%${likeLiteral(s)}%`;

/**
 * A ranked page must state what it is not showing. Every top-N table in the area
 * silently dropped its tail, so a reader could not tell a complete list from a
 * truncated one, and the visible rows did not foot to the total.
 */
export interface Tail {
  rows: number;
  total: string;
  /** True when the page IS the whole set, so the surface can omit the tail row
   *  rather than render a zero. */
  complete: boolean;
}

export function tailOf(shownRows: number, shownTotal: string, allRows: number, allTotal: string): Tail {
  const rows = Math.max(0, allRows - shownRows);
  const total = (Number(allTotal) - Number(shownTotal)).toFixed(2);
  return { rows, total, complete: rows === 0 };
}

/** Share of the grand total, as a display string. Null when the denominator is
 *  zero, where a share is undefined rather than infinite. */
export function shareOf(value: string, grandTotal: string): string | null {
  const v = Math.abs(Number(value));
  const g = Math.abs(Number(grandTotal));
  if (!Number.isFinite(v) || !Number.isFinite(g) || g === 0) return null;
  const pct = (v / g) * 100;
  return `${pct < 0.1 && pct > 0 ? "<0.1" : (Math.round(pct * 10) / 10).toString()}%`;
}

/** The searchParams a row-set surface owns, so links, forms and the export route
 *  all compose the same keys and nothing silently drops one. */
export const ROWSET_KEYS = ["q", "sort", "dir", "page", "pageSize", "minAbs"] as const;

/**
 * Build an href preserving the surface's state. Values go in RAW: SortTh and
 * Pagination call URLSearchParams.set themselves, so pre-encoding double-encodes
 * and matches nothing.
 */
export function rowsetHref(
  basePath: string,
  current: Record<string, string | undefined>,
  over: Record<string, string | undefined> = {},
  extraKeys: readonly string[] = [],
): string {
  const p = new URLSearchParams();
  for (const k of [...ROWSET_KEYS, ...extraKeys]) {
    const v = k in over ? over[k] : current[k];
    if (v) p.set(k, v);
  }
  const s = p.toString();
  return s ? `${basePath}?${s}` : basePath;
}
