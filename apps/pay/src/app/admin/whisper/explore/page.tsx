import Link from "next/link";
import { clsx } from "clsx";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { formatAdminDate } from "@/lib/admin-format";
import { getWhisperStatus } from "@/lib/whisper/queries";
import {
  DIMENSIONS,
  DIMENSION_KEYS,
  getFacets,
  getPivot,
  getRank,
  getSeries,
  type DimensionKey,
} from "@/lib/whisper/explore";
import { EXPLORE_KEYS, FORMS, exploreHref, resolveExploreQuery } from "@/lib/whisper/explore-query";
import { GROUPABLE_MEASURES, type CellState, type Measure } from "@/lib/whisper/measures";
import { FACET_KEYS, describeFacets, facetParams } from "@/lib/whisper/facets";
import { JOURNAL_CLASSES, JOURNAL_TRADE_KINDS, getJournalPage } from "@/lib/whisper/journal-data";
import { getDelta, getDimBridge, getExplain, type DeltaResult, type DimBridgeResult, type ExplainResult } from "@/lib/whisper/compare";
import { getCadence, getConcentration, getDist, getMatrix, getSparkGrid } from "@/lib/whisper/forms";
import { ChartFrame, ConcentrationCurve, DistBars, Spark, heatFill } from "@/components/admin/charts";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { saveView, saveSet } from "@/app/admin/whisper/actions";
import { getSets } from "@/lib/whisper/desk";
import { AutoSubmitSelect, Section, Pill, Money, Delta, Num, Bars, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Explore · GnomeWhisper" };
export const dynamic = "force-dynamic";

const BASE = "/admin/whisper/explore";

/**
 * The dimensions `explain` sweeps. Deliberately not every dimension: month and rule
 * version are near-constant inside one period, so they would always rank as perfectly
 * concentrated and always be noise at the top of the list.
 */
const EXPLAIN_DIMS: DimensionKey[] = [
  "counterparty",
  "item",
  "class",
  "subclass",
  "tradeKind",
  "account",
  "day",
  "hour",
  "dow",
  "plugin",
  "ruleKey",
];

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function WhisperExplorePage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireArea("whisper");
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;

  // One parser, shared with /api/whisper/sql, so the statement a reader copies is the
  // statement behind the number they are looking at.
  const q = await resolveExploreQuery(sp);
  const { form, measure, window: w, facets } = q;

  const href = (over: Record<string, string | undefined>) => exploreHref(BASE, sp, over);

  const ledgerParams = () => {
    const p = facetParams(facets);
    if (!p.has("from")) p.set("from", w.start.toISOString().slice(0, 10));
    return p;
  };
  /** A rank row's drill lands on the Ledger with the same cut plus this row's own
   *  value. `day` has no single facet, so it composes the from/to pair that means the
   *  same thing. */
  const drillHref = (param: string, value: string): string => {
    const p = ledgerParams();
    if (param === "day") {
      p.set("from", value);
      p.set("to", value);
    } else {
      p.set(param, value);
    }
    return `/admin/whisper/txns?${p.toString()}`;
  };
  const ledgerHref = `/admin/whisper/txns?${ledgerParams().toString()}`;
  const sqlHref = `/api/whisper/sql?${new URLSearchParams(
    Object.entries(sp).filter(([, v]) => v) as [string, string][],
  ).toString()}`;

  /**
   * The comparing forms need a prior window. When the selected period has none (an
   * all-time window has nothing before it) they say so instead of comparing against
   * an empty range and reporting the whole period as arrivals.
   */
  const dispatch = () => {
    switch (form) {
      case "rank":
        return getRank(w, facets, q.dim, measure, q.limit);
      case "pivot":
        return getPivot(w, facets, q.dim, q.col, measure);
      case "series":
        return getSeries(w, facets, measure, q.split);
      case "delta":
        return q.prior
          ? getDelta(w, q.prior, facets, q.dim, measure)
          : Promise.resolve({ kind: "noprior" as const });
      case "explain":
        return q.prior
          ? getExplain(w, q.prior, facets, measure, EXPLAIN_DIMS)
          : Promise.resolve({ kind: "noprior" as const });
      case "bridge":
        return getDimBridge(w, facets, q.dim, measure);
      case "dist":
        return getDist(w, facets);
      case "concentration":
        return getConcentration(w, facets, q.dim);
      case "matrix":
        return getMatrix(w, facets, q.dim, q.col, measure);
      case "cadence":
        return getCadence(w, facets, q.dim).then((series) => ({ kind: "cadence" as const, series }));
      case "sparkgrid":
        return getSparkGrid(w, facets, q.dim, measure);
      default:
        return getJournalPage({
          filters: { ...facets, from: facets.from ?? w.start.toISOString().slice(0, 10) },
          page: 1,
          pageSize: 100,
        }).then((page) => ({ kind: "journal" as const, page }));
    }
  };

  const [rail, status, accounts, asOf, sets, result] = await Promise.all([
    getFacets(w, facets, measure),
    getWhisperStatus(),
    prisma.whisperAccount.findMany({ orderBy: { accountId: "asc" } }),
    measure.asOf(),
    getSets(),
    dispatch(),
  ]);

  const activeFilters = FACET_KEYS.filter((k) => sp[k]);
  const maxPct =
    result.kind === "rank" ? Math.max(0, ...result.rows.map((r) => pctOf(r.share))) : 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="explore" period={sp.period} />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      <PeriodPicker basePath={BASE} active={sp.period ?? "all"} months={q.months} />

      {/* The query bar. One GET form: no state to lose, every cut is a URL, and the
          back button is the undo. */}
      <form method="get" action={BASE} className="adm-card flex flex-wrap items-end gap-2 p-3">
        {sp.period && <input type="hidden" name="period" value={sp.period} />}
        <Field label="Form">
          <AutoSubmitSelect name="form" defaultValue={form} options={FORMS.map((f) => ({ value: f, label: f }))} />
        </Field>
        <Field label="Measure">
          <AutoSubmitSelect name="measure" defaultValue={q.ratio ? measureBase(sp.measure) : measure.id} options={measureOptions()} />
        </Field>
        {/* The ratio builder. Any two additive measures at the same grain and
            perspective; anything else is refused at construction and says why. */}
        <Field label="Per">
          <AutoSubmitSelect
            name="over"
            defaultValue={sp.over ?? ""}
            options={[{ value: "", label: "nothing" }, ...measureOptions()]}
          />
        </Field>
        {form !== "journal" && form !== "series" && form !== "explain" && form !== "dist" && (
          <Field label={form === "pivot" ? "Rows" : "By"}>
            <AutoSubmitSelect name="dim" defaultValue={q.dim} options={dimOptions()} />
          </Field>
        )}
        {(form === "pivot" || form === "matrix") && (
          <Field label="Columns">
            <AutoSubmitSelect name="col" defaultValue={q.col} options={dimOptions()} />
          </Field>
        )}
        {form === "series" && (
          <Field label="Split by">
            <AutoSubmitSelect
              name="split"
              defaultValue={q.split ?? ""}
              options={[{ value: "", label: "nothing" }, ...dimOptions()]}
            />
          </Field>
        )}
        {(form === "delta" || form === "explain") && (
          <Field label="Against">
            <AutoSubmitSelect
              name="vs"
              defaultValue={sp.vs ?? ""}
              options={[
                { value: "", label: "preceding period" },
                ...q.months.map((mo) => ({ value: mo, label: mo })),
              ]}
            />
          </Field>
        )}

        <span className="mx-1 h-7 w-px self-center bg-[color:var(--adm-border-2)]" />

        <Field label="Class">
          <AutoSubmitSelect
            name="cls"
            defaultValue={sp.cls ?? ""}
            options={[{ value: "", label: "any" }, ...JOURNAL_CLASSES.map((c) => ({ value: c, label: c }))]}
          />
        </Field>
        <Field label="Kind">
          <AutoSubmitSelect
            name="tradeKind"
            defaultValue={sp.tradeKind ?? ""}
            options={[{ value: "", label: "any" }, ...JOURNAL_TRADE_KINDS.map((c) => ({ value: c, label: c }))]}
          />
        </Field>
        <Field label="Account">
          <AutoSubmitSelect
            name="account"
            defaultValue={sp.account ?? ""}
            options={[
              { value: "", label: "any" },
              ...accounts.map((a) => ({ value: String(a.accountId), label: a.label ?? String(a.accountId) })),
            ]}
          />
        </Field>
        <Field label="Counterparty">
          <input name="counterparty" defaultValue={sp.counterparty ?? ""} className="adm-input w-32" />
        </Field>
        <Field label="Item">
          <input name="item" defaultValue={sp.item ?? ""} className="adm-input w-32" />
        </Field>
        {/* One box across memo, counterparty and itemName. memo is the only field
            that reaches the null-counterparty rows. */}
        <Field label="Text">
          <input name="q" defaultValue={sp.q ?? ""} className="adm-input w-32" placeholder="memo, name or item" />
        </Field>
        <button type="submit" className="adm-btn">
          Run
        </button>
        {activeFilters.length > 0 && (
          <Link href={href(Object.fromEntries(FACET_KEYS.map((k) => [k, undefined])))} className="adm-btn">
            Clear {activeFilters.length}
          </Link>
        )}
      </form>

      {q.sets.length > 0 && (
        <div className="adm-card p-2 text-xs">
          {q.sets.map((st) => (
            <div key={`${st.param}:${st.name}`}>
              {st.missing ? (
                <>
                  <Pill tone="neg">set missing</Pill>{" "}
                  <span className="adm-dim">
                    No set named {st.name}. The {st.param} filter was dropped rather than matched literally, which would have
                    returned an empty answer that looked real.
                  </span>
                </>
              ) : (
                <>
                  <Pill>set</Pill>{" "}
                  <span className="adm-dim">
                    {st.param} restricted to the {st.size} keys in {st.name}, matched exactly.
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {q.ratio?.refusedReason && (
        <div className="adm-card p-2 text-xs">
          <Pill tone="neg">ratio refused</Pill>{" "}
          <span className="adm-dim">
            {q.ratio.over.label} cannot be the denominator: {q.ratio.refusedReason}. Showing {measure.label} alone.
          </span>
        </div>
      )}

      {/* A question worth asking twice is worth saving. The view stores the query as
          an object and restores the exact URL, so a standing question is restored, not
          rebuilt from memory. */}
      <div className="flex flex-wrap items-end gap-3">
        <form action={saveView} className="flex items-end gap-1">
          <input type="hidden" name="path" value={BASE} />
          <input type="hidden" name="query" value={new URLSearchParams(Object.entries(sp).filter(([, v]) => v) as [string, string][]).toString()} />
          <Field label="Save this cut">
            <input name="name" placeholder="name it" className="adm-input w-44" />
          </Field>
          <button type="submit" className="adm-btn">
            Pin
          </button>
        </form>

        {/* Only a dimension with a facet behind it can become a set: a set of keys
            nothing can filter by is a list nobody can use. */}
        {result.kind === "rank" && result.rows.some((r) => r.drill !== null) && (
          <form action={saveSet} className="flex items-end gap-1">
            <input type="hidden" name="kind" value={result.dimension} />
            <input type="hidden" name="keys" value={result.rows.map((r) => r.drill?.value).filter(Boolean).join("\n")} />
            <Field label={`Save these ${result.rows.length} keys as a set`}>
              <input name="name" placeholder="set name" className="adm-input w-44" />
            </Field>
            <button type="submit" className="adm-btn">
              Save set
            </button>
          </form>
        )}

        {sets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <span className="adm-faint">sets:</span>
            {sets.map((st) => (
              <Link key={st.id} href={href({ [st.kind === "item" ? "item" : "counterparty"]: `@set:${st.name}` })} className="adm-btn">
                {st.name} <span className="adm-faint">{st.size}</span>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[12rem_1fr_17rem]">
        {/* The facet rail. Every value is a live filter against the CURRENT cut, so
            the counts narrow as the cut narrows rather than describing the whole
            corpus from the side of the page. */}
        <div className="flex flex-col gap-3">
          {rail.map((fc) => (
            <div key={fc.key} className="adm-card p-2">
              <div className="mb-1 text-[0.62rem] uppercase tracking-wide adm-faint">{fc.label}</div>
              {fc.values.length === 0 ? (
                <div className="text-xs adm-faint">none</div>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {fc.values.map((v) => {
                    const active = sp[fc.param] === v.key;
                    return (
                      <li key={v.key}>
                        <Link
                          href={href({ [fc.param]: active ? undefined : v.key })}
                          className={clsx(
                            "flex items-baseline justify-between gap-2 rounded px-1 py-0.5 text-xs hover:bg-[color:var(--adm-surface-2)]",
                            active && "bg-[color:var(--adm-surface-2)] font-semibold text-[color:var(--adm-text)]",
                          )}
                          title={`${v.name} · ${v.gross} gross · ${v.postings} postings`}
                        >
                          <span className="truncate">{v.name}</span>
                          <span className="shrink-0 tabular-nums adm-faint">{v.postings}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {result.kind === "rank" && (
            <Section
              title={`${measure.label} by ${DIMENSIONS[result.dimension].label.toLowerCase()}`}
              action={
                <div className="flex items-center gap-1">
                  {[10, 25, 50, 100].map((n) => (
                    <Link
                      key={n}
                      href={href({ limit: String(n) })}
                      className={clsx("adm-btn", q.limit === n && "pointer-events-none font-semibold")}
                    >
                      {n}
                    </Link>
                  ))}
                </div>
              }
            >
              <TableWrap>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>{DIMENSIONS[result.dimension].label}</th>
                      <th className="num">{measure.label}</th>
                      <th className="num">Share</th>
                      <th />
                      <th className="num">Postings</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r) => {
                      const pct = pctOf(r.share);
                      // Bars scale to the biggest visible row, not to 100. Shares
                      // partition magnitude, so on a long tail every bar would
                      // otherwise be a sliver and the column would carry nothing.
                      const width = maxPct > 0 ? (pct / maxPct) * 100 : 0;
                      return (
                        <tr key={r.key}>
                          <td className="max-w-[22rem] truncate">
                            {r.drill ? (
                              <Link href={drillHref(r.drill.param, r.drill.value)} className="adm-link">
                                {r.key}
                              </Link>
                            ) : (
                              r.key
                            )}
                          </td>
                          <td className="num">
                            <Val m={measure} v={r.value} />
                          </td>
                          <td className="num adm-dim">{r.share ?? ""}</td>
                          <td className="w-28">
                            {r.share !== null && (
                              <div className="h-2 w-full bg-[color:var(--adm-border)]">
                                <div
                                  className="h-full bg-[color:var(--adm-accent)]"
                                  style={{ width: `${Math.min(100, width).toFixed(2)}%`, opacity: 0.8 }}
                                />
                              </div>
                            )}
                          </td>
                          <td className="num adm-dim">
                            <Num value={r.postings} />
                          </td>
                        </tr>
                      );
                    })}
                    {/* The tail always renders when it is non-empty, so the visible
                        rows plus one line foot to the total. */}
                    {result.tail && !result.tail.complete && (
                      <tr className="adm-dim">
                        <td>
                          {result.tail.rows.toLocaleString("en-US")} more{" "}
                          {DIMENSIONS[result.dimension].label.toLowerCase()}
                        </td>
                        <td className="num">
                          <Val m={measure} v={result.tail.total} />
                        </td>
                        <td colSpan={3} />
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th>Total</th>
                      <th className="num">
                        <Cell state={result.total} m={measure} />
                      </th>
                      <th colSpan={3} />
                    </tr>
                  </tfoot>
                </table>
              </TableWrap>
              <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
                {measure.additive ? (
                  <>
                    Share is of total movement ({result.magnitude}), not of the net total, so it partitions to 100 even when
                    the measure cancels.
                  </>
                ) : (
                  <>
                    {measure.label} is not addable across rows, so there is no share column and the total is recomputed over
                    the base rows rather than summed.
                  </>
                )}
              </div>
            </Section>
          )}

          {result.kind === "pivot" && (
            <Section
              title={`${measure.label}: ${DIMENSIONS[result.rowDim].label} by ${DIMENSIONS[result.colDim].label.toLowerCase()}`}
              action={
                result.colsTruncated || result.rowsTruncated ? (
                  <Pill tone="warn">
                    {[result.rowsTruncated && "rows", result.colsTruncated && "columns"].filter(Boolean).join(" and ")}{" "}
                    {measure.additive ? "folded into (other)" : "capped"}
                  </Pill>
                ) : undefined
              }
            >
              <TableWrap>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th className="sticky left-0 bg-[color:var(--adm-surface)]">{DIMENSIONS[result.rowDim].label}</th>
                      {result.cols.map((c) => (
                        <th key={c} className="num max-w-[8rem] truncate" title={c}>
                          {c}
                        </th>
                      ))}
                      <th className="num">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r) => (
                      <tr key={r.key}>
                        <td className="sticky left-0 max-w-[16rem] truncate bg-[color:var(--adm-surface)]" title={r.key}>
                          {r.key}
                        </td>
                        {r.cells.map((v, i) => (
                          <td key={i} className="num">
                            {v === null || v === "0.00" ? <span className="adm-faint">.</span> : <Val m={measure} v={v} />}
                          </td>
                        ))}
                        <td className="num font-semibold">
                          <Cell state={r.total} m={measure} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th className="sticky left-0 bg-[color:var(--adm-surface)]">Total</th>
                      {result.colTotals.map((v, i) => (
                        <th key={i} className="num">
                          <Cell state={v} m={measure} />
                        </th>
                      ))}
                      <th className="num">
                        <Cell state={result.grand} m={measure} />
                      </th>
                    </tr>
                  </tfoot>
                </table>
              </TableWrap>
            </Section>
          )}

          {result.kind === "series" && <SeriesPanel result={result} measure={measure} />}

          {result.kind === "noprior" && (
            <AdminEmpty>
              This period has no preceding one to compare against. Pick a month, or choose an explicit period under Against.
            </AdminEmpty>
          )}

          {result.kind === "delta" && (
            <DeltaPanel
              result={result}
              measure={measure}
              label={q.priorLabel}
              drillHref={drillHref}
              dimLabel={DIMENSIONS[result.dimension].label}
            />
          )}

          {result.kind === "explain" && <ExplainPanel result={result} measure={measure} label={q.priorLabel} href={href} />}

          {result.kind === "bridge" && (
            <BridgePanel result={result} measure={measure} drillHref={drillHref} dimLabel={DIMENSIONS[result.dimension].label} />
          )}

          {result.kind === "dist" && (
            <Section title="Posting size" action={<Pill>{result.bins.length} decades</Pill>}>
              <div className="p-3">
                <DistBars bins={result.bins} />
              </div>
              <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
                Both panels, always. The smallest bins hold almost every posting and almost none of the money, so a
                count-only histogram inverts the picture. Buckets are one per power of ten, because posting size spans
                seven orders of magnitude.
              </div>
            </Section>
          )}

          {result.kind === "concentration" && (
            <Section
              title={`How concentrated ${DIMENSIONS[result.dimension].label.toLowerCase()} is`}
              action={<Pill>{result.keys} keys</Pill>}
            >
              <div className="flex flex-wrap items-start gap-6 p-3">
                <ChartFrame title="Cumulative share" note="half and four fifths marked">
                  <ConcentrationCurve curve={result.curve} keysTo50={result.keysTo50} keysTo80={result.keysTo80} />
                </ChartFrame>
                <div className="flex flex-col gap-2 text-xs">
                  <Figure k="Keys carrying half">
                    <Num value={result.keysTo50} />
                    <span className="adm-faint"> of {result.keys}</span>
                  </Figure>
                  <Figure k="Keys carrying four fifths">
                    <Num value={result.keysTo80} />
                    <span className="adm-faint"> of {result.keys}</span>
                  </Figure>
                  <Figure k="Herfindahl">{result.hhi.toFixed(4)}</Figure>
                  <Figure k="Gross">
                    <Money amount={result.gross} />
                  </Figure>
                </div>
              </div>
              <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
                Computed over this cut alone. Concentration on shop sales and on transfers are different businesses, and one
                figure across both describes neither.
              </div>
            </Section>
          )}

          {result.kind === "matrix" && (
            <Section
              title={`${measure.label}: ${DIMENSIONS[result.rowDim].label} against ${DIMENSIONS[result.colDim].label.toLowerCase()}`}
              action={result.refusal ? <Pill tone="warn">pattern not supported</Pill> : undefined}
            >
              <TableWrap>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th className="sticky left-0 bg-[color:var(--adm-surface)]">{DIMENSIONS[result.rowDim].label}</th>
                      {result.cols.map((c) => (
                        <th key={c} className="num max-w-[7rem] truncate" title={c}>
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r) => (
                      <tr key={r}>
                        <td className="sticky left-0 max-w-[14rem] truncate bg-[color:var(--adm-surface)]">{r}</td>
                        {result.cols.map((c) => {
                          const cell = result.cells.get(`${r}|${c}`);
                          return (
                            <td
                              key={c}
                              className="num"
                              style={{ background: cell ? heatFill(Number(cell.value), result.min, result.max) : undefined }}
                            >
                              {cell ? (
                                <>
                                  <Val m={measure} v={cell.value} />
                                  {/* n in EVERY cell. A dark cell holding one large
                                      posting and one holding four hundred look
                                      identical without it, and only one is a pattern. */}
                                  <div className="text-[0.55rem] adm-faint">n {cell.n}</div>
                                </>
                              ) : (
                                <span className="adm-faint">.</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              {result.refusal && (
                <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-xs adm-warn">{result.refusal}</div>
              )}
            </Section>
          )}

          {result.kind === "cadence" && (
            <Section title={`How regularly ${DIMENSIONS[q.dim].label.toLowerCase()} arrives`}>
              <TableWrap>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>{DIMENSIONS[q.dim].label}</th>
                      <th className="num">Active days</th>
                      <th className="num">Median gap</th>
                      <th className="num">p90 gap</th>
                      <th className="num">Silent for</th>
                      <th>Gaps</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {result.series.slice(0, 60).map((sr) => (
                      <tr key={sr.key}>
                        <td className="max-w-[18rem] truncate">{sr.key}</td>
                        <td className="num adm-dim">
                          <Num value={sr.occurrences} />
                        </td>
                        {/* Below the floor the figure is not computed at all: a p90 over
                            three gaps is the second-largest of three numbers wearing a
                            percentile's name. */}
                        <td className="num" colSpan={sr.unevaluable ? 2 : 1}>
                          {sr.unevaluable ? (
                            <span className="adm-faint">{sr.unevaluable}</span>
                          ) : (
                            `${sr.medianGap}d`
                          )}
                        </td>
                        {!sr.unevaluable && <td className="num">{sr.p90Gap}d</td>}
                        <td className="num adm-dim">{sr.daysSinceLast}d</td>
                        <td className="w-40">
                          <Spark values={sr.gaps} height={20} width={140} tone="accent" title={sr.gaps.join(", ")} />
                        </td>
                        <td>{sr.dormant && <Pill tone="warn">past its own p90</Pill>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
                Dormancy is judged against each series own p90, never a shared constant. A weekly payment silent for nine
                days and a daily one silent for nine days are not the same event.
              </div>
            </Section>
          )}

          {result.kind === "sparkgrid" && (
            <Section
              title={`${measure.label} per ${DIMENSIONS[result.dimension].label.toLowerCase()}`}
              action={<Pill>{result.panels.length} panels</Pill>}
            >
              <div className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
                {result.panels.map((p) => (
                  <div key={p.key} className="flex flex-col gap-0.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-xs" title={p.key}>
                        {p.key}
                      </span>
                      <span className="shrink-0 text-xs tabular-nums">
                        <Val m={measure} v={p.total} />
                      </span>
                    </div>
                    <Spark values={p.values} width={220} height={30} title={`${p.key}: peak ${p.max}`} />
                    {/* The per-panel max is printed because each panel is normalised to
                        ITSELF. A shared domain across keys three orders of magnitude
                        apart renders everything below the largest as a flat line. */}
                    <div className="text-[0.55rem] adm-faint">peak {p.max.toFixed(2)}</div>
                  </div>
                ))}
              </div>
              <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
                Each panel is scaled to its own peak, which is printed. These show each key shape, never their relative size.
              </div>
            </Section>
          )}

          {result.kind === "journal" && (
            <Section
              title="Rows"
              action={
                <Link href={ledgerHref} className="adm-btn">
                  Open in Ledger
                </Link>
              }
            >
              <TableWrap>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Account</th>
                      <th>Class</th>
                      <th>Counterparty</th>
                      <th>Item</th>
                      <th className="num">Qty</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.page.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap adm-dim">{r.settledAt.slice(0, 16).replace("T", " ")}</td>
                        <td className="whitespace-nowrap">{r.accountLabel}</td>
                        <td className="whitespace-nowrap">{r.tradeKind ?? r.cls}</td>
                        <td className="max-w-[12rem] truncate">{r.counterparty ?? ""}</td>
                        <td className="max-w-[14rem] truncate">{r.itemName ?? ""}</td>
                        <td className="num adm-dim">{r.qty ?? ""}</td>
                        <td className="num">
                          <Money amount={r.amount} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              {result.page.total > result.page.rows.length && (
                <div className="p-2 text-xs adm-faint">
                  First {result.page.rows.length} of {result.page.total.toLocaleString("en-US")}. The Ledger pages, sorts and
                  exports the whole set.
                </div>
              )}
            </Section>
          )}

          {w.empty && <AdminEmpty>The selected period lies outside the corpus.</AdminEmpty>}
        </div>

        {/* The provenance drawer. Every figure on this page can be traced to its
            definition, its version, its as-of and the exact statement behind it,
            without leaving the page or trusting the label. */}
        <aside className="flex flex-col gap-3">
          <div className="adm-card flex flex-col gap-2 p-3 text-xs">
            <div className="text-[0.62rem] uppercase tracking-wide adm-faint">Provenance</div>
            <div>
              <div className="font-semibold text-[color:var(--adm-text)]">{measure.label}</div>
              <div className="adm-faint">
                {measure.id} v{measure.version}
              </div>
            </div>
            <p className="adm-dim">{measure.definition}</p>
            <dl className="flex flex-col gap-1">
              <Row k="Books">{measure.perspective}</Row>
              <Row k="Grain">{measure.grain}</Row>
              <Row k="Unit">{measure.unit}</Row>
              <Row k="Addable">
                {measure.additive ? "yes" : <span className="adm-warn">no, subtotals refuse</span>}
              </Row>
              {measure.minObservations !== null && <Row k="Floor">{measure.minObservations} observations</Row>}
              <Row k="Sources">{measure.sources.join(", ")}</Row>
              <Row k="As of">{asOf ? formatAdminDate(asOf, "minute") : <span className="adm-faint">never</span>}</Row>
              <Row k="Window">
                {w.start.toISOString().slice(0, 10)} to {w.end.toISOString().slice(0, 10)}
                <span className="adm-faint"> (end exclusive)</span>
              </Row>
            </dl>
            {activeFilters.length > 0 && (
              <div>
                <div className="text-[0.62rem] uppercase tracking-wide adm-faint">Cut</div>
                <ul className="mt-0.5 flex flex-col gap-0.5 adm-dim">
                  {describeFacets(facets).map((d) => (
                    <li key={d} className="truncate" title={d}>
                      {d}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-wrap gap-1 pt-1">
              <Link href={ledgerHref} className="adm-btn">
                Open rows
              </Link>
              <a href={sqlHref} className="adm-btn" target="_blank" rel="noreferrer">
                SQL
              </a>
            </div>
          </div>

          <div className="adm-card p-2">
            <div className="mb-1 text-[0.62rem] uppercase tracking-wide adm-faint">Statement</div>
            <pre className="max-h-72 overflow-auto whitespace-pre text-[0.6rem] leading-relaxed adm-dim">{q.sql.trim()}</pre>
          </div>
        </aside>
      </div>
    </div>
  );
}

const pctOf = (share: string | null) => Number((share ?? "0").replace(/[<%]/g, ""));
const measureBase = (id: string | undefined) => (id && GROUPABLE_MEASURES.some((m) => m.id === id) ? id : "net");
const measureOptions = () => GROUPABLE_MEASURES.map((m) => ({ value: m.id, label: m.label }));
const dimOptions = () => DIMENSION_KEYS.map((k) => ({ value: k, label: DIMENSIONS[k].label }));

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[0.62rem] uppercase tracking-wide adm-faint">{label}</span>
      {children}
    </label>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="adm-faint">{k}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

/** A plain value in the measure's own unit. Money goes through the money formatter;
 *  a unit price and a count deliberately do not. */
function Val({ m, v }: { m: Measure; v: string }) {
  if (m.unit === "MONEY") return <Money amount={v} />;
  return <Num value={v} />;
}

/** A cell that may refuse. A refusal renders as a marker with its reason on hover,
 *  never as a blank and never as a number. */
function Cell({ state, m }: { state: CellState; m: Measure }) {
  if (state.kind === "value") return <Val m={m} v={state.value} />;
  return (
    <span className={state.kind === "refused" ? "adm-warn" : "adm-faint"} title={state.reason}>
      {state.kind === "refused" ? "refused" : "n/a"}
    </span>
  );
}

const BUCKET_TONE = { common: undefined, arrived: "pos", departed: "neg" } as const;

/**
 * Two windows on one row set, with every key's contribution to the move.
 *
 * The FULL OUTER JOIN is the point: a key that traded last period and not this one
 * contributes its whole prior figure to the change, and an inner join would drop
 * exactly the rows a reader is looking for.
 */
function DeltaPanel({
  result,
  measure,
  label,
  drillHref,
  dimLabel,
}: {
  result: DeltaResult;
  measure: Measure;
  label: string;
  drillHref: (param: string, value: string) => string;
  dimLabel: string;
}) {
  if (result.refused) return <AdminEmpty>{result.refused}</AdminEmpty>;
  const maxShare = Math.max(0, ...result.rows.map((r) => pctOf(r.share)));
  return (
    <Section
      title={`${measure.label} change by ${dimLabel.toLowerCase()}`}
      action={
        <div className="flex items-center gap-2 text-xs">
          <Pill>vs {label}</Pill>
          <span className="adm-faint">
            {result.counts.common} common · <span className="adm-pos">{result.counts.arrived} arrived</span> ·{" "}
            <span className="adm-neg">{result.counts.departed} departed</span>
          </span>
        </div>
      }
    >
      <div className="flex flex-wrap gap-6 border-b border-[color:var(--adm-border)] px-3 py-2 text-xs">
        <Figure k="Prior">
          <Cell state={result.priorTotal} m={measure} />
        </Figure>
        <Figure k="This period">
          <Cell state={result.nowTotal} m={measure} />
        </Figure>
        <Figure k="Change">
          <Cell state={result.headline} m={measure} />
        </Figure>
        {/* Churn beside the headline, because a period where nothing happened and one
            where large opposite moves cancelled produce the same headline. */}
        <Figure k="Movement across keys">
          <Money amount={result.churn} />
        </Figure>
      </div>
      <TableWrap>
        <table className="adm-table">
          <thead>
            <tr>
              <th>{dimLabel}</th>
              <th className="num">Prior</th>
              <th className="num">Now</th>
              <th className="num">Change</th>
              <th className="num">Share</th>
              <th />
              <th />
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r) => (
              <tr key={`${r.bucket}:${r.key}`}>
                <td className="max-w-[20rem] truncate">
                  {r.drill ? (
                    <Link href={drillHref(r.drill.param, r.drill.value)} className="adm-link">
                      {r.key}
                    </Link>
                  ) : (
                    r.key
                  )}
                </td>
                <td className="num adm-dim">
                  <Val m={measure} v={r.prior} />
                </td>
                <td className="num adm-dim">
                  <Val m={measure} v={r.now} />
                </td>
                <td className="num">
                  <Delta amount={r.delta} />
                </td>
                <td className="num adm-dim">{r.share ?? ""}</td>
                <td className="w-24">
                  <div className="h-2 w-full bg-[color:var(--adm-border)]">
                    <div
                      className={clsx("h-full", Number(r.delta) < 0 ? "bg-[color:var(--adm-neg)]" : "bg-[color:var(--adm-pos)]")}
                      style={{
                        width: `${(maxShare > 0 ? Math.min(100, (pctOf(r.share) / maxShare) * 100) : 0).toFixed(2)}%`,
                        opacity: 0.8,
                      }}
                    />
                  </div>
                </td>
                <td>
                  {r.bucket !== "common" && <Pill tone={BUCKET_TONE[r.bucket]}>{r.bucket}</Pill>}
                </td>
              </tr>
            ))}
            {result.tail && (
              <tr className="adm-dim">
                <td>{result.tail.keys.toLocaleString("en-US")} more</td>
                <td colSpan={2} />
                <td className="num">
                  <Delta amount={result.tail.delta} />
                </td>
                <td colSpan={3} />
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <th>Total</th>
              <th className="num">
                <Cell state={result.priorTotal} m={measure} />
              </th>
              <th className="num">
                <Cell state={result.nowTotal} m={measure} />
              </th>
              <th className="num">
                <Cell state={result.headline} m={measure} />
              </th>
              <th colSpan={3} />
            </tr>
          </tfoot>
        </table>
      </TableWrap>
    </Section>
  );
}

/**
 * The one form that proposes rather than answers.
 *
 * It reports WHERE the movement sits, ranked by how concentrated each dimension's
 * change is. That is a fact. Why it moved is left to the reader, and the churn beside
 * each rank makes a tightly concentrated move over trivial money read as trivial.
 */
function ExplainPanel({
  result,
  measure,
  label,
  href,
}: {
  result: ExplainResult;
  measure: Measure;
  label: string;
  href: (over: Record<string, string | undefined>) => string;
}) {
  if (result.refused) return <AdminEmpty>{result.refused}</AdminEmpty>;
  return (
    <Section title={`What moved ${measure.label.toLowerCase()}`} action={<Pill>vs {label}</Pill>}>
      <div className="flex flex-wrap gap-6 border-b border-[color:var(--adm-border)] px-3 py-2 text-xs">
        <Figure k="Prior">
          <Cell state={result.priorTotal} m={measure} />
        </Figure>
        <Figure k="This period">
          <Cell state={result.nowTotal} m={measure} />
        </Figure>
        <Figure k="Change">
          <Cell state={result.headline} m={measure} />
        </Figure>
      </div>
      <TableWrap>
        <table className="adm-table">
          <thead>
            <tr>
              <th>Dimension</th>
              <th className="num">Keys</th>
              <th className="num">Movement</th>
              <th className="num">Keys to 80%</th>
              <th className="num">of keys</th>
              <th className="num">Top key</th>
              <th>Largest movers</th>
            </tr>
          </thead>
          <tbody>
            {result.dimensions.map((d) => (
              <tr key={d.dimension}>
                <td>
                  <Link href={href({ form: "delta", dim: d.dimension })} className="adm-link">
                    {d.label}
                  </Link>
                </td>
                <td className="num adm-dim">
                  <Num value={d.keys} />
                </td>
                <td className="num adm-dim">
                  <Money amount={d.churn} />
                </td>
                <td className="num">{d.keysTo80}</td>
                <td className="num adm-dim">{(d.focus * 100).toFixed(1)}%</td>
                <td className="num adm-dim">{(d.topShare * 100).toFixed(1)}%</td>
                <td className="max-w-[26rem] truncate text-xs adm-dim">
                  {d.top.map((t) => `${t.key} ${t.delta}`).join("  ·  ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
        Ranked by the fraction of a dimension&apos;s keys needed to account for 80 percent of its movement. Five names out of
        683 is a finding; two accounts out of two is arithmetic. This says where the movement is, never why.
      </div>
    </Section>
  );
}

/** Opening, movement by any key, closing. The residual is an algebraic identity: it
 *  is zero or the buckets do not partition the postings. */
function BridgePanel({
  result,
  measure,
  drillHref,
  dimLabel,
}: {
  result: DimBridgeResult;
  measure: Measure;
  drillHref: (param: string, value: string) => string;
  dimLabel: string;
}) {
  return (
    <Section
      title={`${measure.label} bridge by ${dimLabel.toLowerCase()}`}
      action={result.anchored ? <Pill tone="pos">anchored to the spine</Pill> : <Pill tone="warn">opening assumed</Pill>}
    >
      <TableWrap>
        <table className="adm-table">
          <tbody>
            <tr>
              <td className="font-semibold">Opening</td>
              <td className="num font-semibold">
                <Money amount={result.opening} />
              </td>
              <td colSpan={2} />
            </tr>
            {result.lines.map((l) => (
              <tr key={l.key}>
                <td className="max-w-[22rem] truncate pl-6">
                  {l.drill ? (
                    <Link href={drillHref(l.drill.param, l.drill.value)} className="adm-link">
                      {l.key}
                    </Link>
                  ) : (
                    l.key
                  )}
                </td>
                <td className="num">
                  <Delta amount={l.amount} />
                </td>
                <td className="num adm-dim">{l.share ?? ""}</td>
                <td />
              </tr>
            ))}
            <tr>
              <td className="pl-6 adm-dim">Residual</td>
              <td className="num">
                {result.residual === "0.00" ? (
                  <span className="adm-faint">0.00</span>
                ) : (
                  <span className="adm-warn">
                    <Money amount={result.residual} />
                  </span>
                )}
              </td>
              <td colSpan={2} className="text-xs adm-faint">
                {result.residual === "0.00"
                  ? "the lines partition the movement"
                  : "keys beyond the visible list, or a bucketing gap"}
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th>Closing</th>
              <th className="num">
                <Money amount={result.closing} />
              </th>
              <th colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </TableWrap>
    </Section>
  );
}

function Figure({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-[0.62rem] uppercase tracking-wide adm-faint">{k}</span>
      <span className="text-sm">{children}</span>
    </div>
  );
}

/**
 * Small multiples on ONE shared scale. Each split value gets its own track, and every
 * track is drawn against the largest absolute value across all of them, so a line
 * that is a tenth of another looks like a tenth.
 */
function SeriesPanel({
  result,
  measure,
}: {
  result: Awaited<ReturnType<typeof getSeries>>;
  measure: Measure;
}) {
  const scaleMax = Math.max(1, ...result.lines.flatMap((l) => l.values.map((v) => Math.abs(v ?? 0))));
  return (
    <Section
      title={`${measure.label} by ${result.bucket}${result.splitBy ? `, split by ${DIMENSIONS[result.splitBy].label.toLowerCase()}` : ""}`}
      action={<Pill>{result.labels.length} buckets</Pill>}
    >
      <div className="flex flex-col divide-y divide-[color:var(--adm-border)]">
        {result.lines.map((l) => (
          <div key={l.key} className="flex items-center gap-3 p-3">
            <div className="w-36 shrink-0 truncate text-xs" title={l.key}>
              {l.key}
            </div>
            <div className="min-w-0 flex-1">
              <Bars
                height={44}
                scaleMax={scaleMax}
                data={result.labels.map((lab, i) => ({
                  label: lab,
                  value: l.values[i] ?? 0,
                  title: `${lab}: ${l.values[i] ?? "no rows"}`,
                }))}
              />
            </div>
            <div className="w-28 shrink-0 text-right text-xs tabular-nums">
              <Cell state={l.total} m={measure} />
            </div>
          </div>
        ))}
      </div>
      <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
        {result.labels[0]} to {result.labels[result.labels.length - 1]}, one scale across every track.
      </div>
    </Section>
  );
}

export { EXPLORE_KEYS };
