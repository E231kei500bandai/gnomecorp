import "@/lib/server-guard";
import { FACET_KEYS, type Facets } from "./facets";
import { DIMENSION_KEYS, exploreGroupBy, isDimension, sqlOf, type DimensionKey } from "./explore";
import { GROUPABLE_MEASURES, MEASURES, buildRatio, type Measure } from "./measures";
import { whisperPageWindow, type WhisperWindow } from "./window";
import { prisma } from "@/lib/db";

/**
 * One parser for the Explorer's URL, shared by the page and the SQL route.
 *
 * The export contract only holds if the screen and the file are built from the same
 * query object. Two parsers drift the first time one of them gains a parameter, and
 * then the SQL a reader copies stops being the SQL behind the number they are looking
 * at, which is worse than offering no SQL at all.
 */

export const FORMS = [
  "rank",
  "pivot",
  "series",
  "delta",
  "explain",
  "bridge",
  "dist",
  "concentration",
  "matrix",
  "cadence",
  "sparkgrid",
  "journal",
] as const;
export type Form = (typeof FORMS)[number];
export const isForm = (v: string | undefined): v is Form => !!v && (FORMS as readonly string[]).includes(v);

/** Everything the surface carries between clicks, so a facet click keeps the form,
 *  the measure and the period rather than resetting to the default cut. */
export const EXPLORE_KEYS = [
  ...FACET_KEYS,
  "period",
  "form",
  "measure",
  "over",
  "dim",
  "col",
  "split",
  "limit",
  "vs",
] as const;

export interface ExploreQuery {
  form: Form;
  /** The window this one is compared against. Null when the form does not compare, or
   *  when the period has no honest prior (an all-time window has nothing before it). */
  prior: WhisperWindow | null;
  /** How the prior was chosen, so the header can say so rather than leaving the
   *  reader to assume a calendar-aligned comparison they did not ask for. */
  priorLabel: string;
  measure: Measure;
  /** Set when the reader built a ratio, so the surface can explain the denominator
   *  or the refusal rather than silently falling back to the numerator. */
  ratio: { over: Measure; refusedReason: string | null } | null;
  dim: DimensionKey;
  col: DimensionKey;
  split: DimensionKey | null;
  limit: number;
  facets: Facets;
  window: WhisperWindow;
  months: string[];
  /** Named sets this query expanded, so the surface can say which and how large. */
  sets: { param: string; name: string; size: number; missing: boolean }[];
  sql: string;
}

const DEFAULT_MEASURE = "net";

export async function resolveExploreQuery(sp: Record<string, string | undefined>): Promise<ExploreQuery> {
  const form: Form = isForm(sp.form) ? sp.form : "rank";
  const dim: DimensionKey = isDimension(sp.dim) ? sp.dim : "counterparty";
  const col: DimensionKey = isDimension(sp.col) ? sp.col : "class";
  const split: DimensionKey | null = isDimension(sp.split) ? sp.split : null;

  const base = groupable(sp.measure) ?? MEASURES[DEFAULT_MEASURE];
  const over = groupable(sp.over);

  // The ratio is built rather than assumed. A pair that cannot honestly divide comes
  // back with a reason, and the surface shows the numerator with the refusal beside
  // it instead of quietly ignoring the request.
  let measure = base;
  let ratio: ExploreQuery["ratio"] = null;
  if (over) {
    const built = buildRatio(base, over);
    if (built.ok) {
      measure = built.measure;
      ratio = { over, refusedReason: null };
    } else {
      ratio = { over, refusedReason: built.reason };
    }
  }

  const facets: Facets = Object.fromEntries(
    FACET_KEYS.filter((k) => sp[k]?.trim()).map((k) => [k, sp[k]]),
  ) as Facets;

  // Named sets. `?counterparty=@set:winddown` expands into an exact-membership list,
  // which is what turns the filter model into an algebra: the names that answered one
  // question become reusable under a different measure without restating them.
  const sets: { param: string; name: string; size: number; missing: boolean }[] = [];
  for (const param of ["counterparty", "item"] as const) {
    const v = facets[param];
    if (!v?.startsWith("@set:")) continue;
    const name = v.slice(5);
    const row = await prisma.whisperSet.findUnique({ where: { name } });
    // A reference to a set that no longer exists drops the predicate and SAYS so. Left
    // in place it would ILIKE for the literal text "@set:winddown" and return nothing,
    // which reads as a real empty answer.
    delete facets[param];
    if (row) {
      facets[param === "counterparty" ? "counterpartyIn" : "itemIn"] = row.keys.join("\n");
      sets.push({ param, name, size: row.keys.length, missing: false });
    } else {
      sets.push({ param, name, size: 0, missing: true });
    }
  }

  const { window, months, prior: alignedPrior } = await whisperPageWindow({
    period: sp.period,
    from: sp.from,
    to: sp.to,
  });

  // An explicit `vs` period wins over the aligned prior. Comparing July to June is the
  // common case and stays the default; comparing July to May is a question the tool
  // should not force into two tabs.
  let prior: WhisperWindow | null = alignedPrior;
  let priorLabel = alignedPrior ? "preceding period" : "no prior period";
  if (sp.vs) {
    const chosen = await whisperPageWindow({ period: sp.vs });
    if (!chosen.window.empty) {
      prior = chosen.window;
      priorLabel = sp.vs;
    }
  }

  const limit = clampLimit(sp.limit);
  // delta, explain and bridge all group on a single dimension, so they share the rank
  // shape for the purposes of the statement behind them.
  // Only three shapes of statement exist behind the twelve forms: one group column,
  // two, or a time axis. The rest differ in how they are READ, not in what they ask.
  const sqlForm = form === "pivot" || form === "matrix" ? "pivot" : form === "series" || form === "sparkgrid" ? "series" : "rank";
  const g = exploreGroupBy(window, sqlForm, dim, col, split);
  const sql = sqlOf(window, facets, measure, g.groupBy, {
    order: g.order,
    limit: form === "rank" ? limit : undefined,
  });

  return { form, prior, priorLabel, measure, ratio, dim, col, split, limit, facets, window, months, sets, sql };
}

function groupable(id: string | undefined): Measure | null {
  if (!id) return null;
  return GROUPABLE_MEASURES.find((m) => m.id === id) ?? null;
}

function clampLimit(v: string | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(200, Math.floor(n)) : 25;
}

/** Build an href preserving the surface's state. Values go in raw; URLSearchParams
 *  encodes them once, and pre-encoding would double-encode the 144 item names that
 *  contain a literal hash. */
export function exploreHref(
  basePath: string,
  current: Record<string, string | undefined>,
  over: Record<string, string | undefined> = {},
): string {
  const p = new URLSearchParams();
  for (const k of EXPLORE_KEYS) {
    const v = k in over ? over[k] : current[k];
    if (v) p.set(k, v);
  }
  const s = p.toString();
  return s ? `${basePath}?${s}` : basePath;
}

export { DIMENSION_KEYS };
