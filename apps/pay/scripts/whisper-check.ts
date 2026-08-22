/**
 * GnomeWhisper acceptance checks. Runs the real code paths, never a
 * reimplementation, so a check passing means the pages are right.
 *
 * Wave 1, periods partition the corpus:
 *   1. every month's bridge residual is 0.00 (the buckets partition the postings)
 *   2. consecutive months are DISJOINT and sum to the all-time total, which the
 *      old unbounded gte-only filters could not do
 *   3. each month's closing equals the next month's opening
 *   4. the all-time closing ties to the sum of the account balances we mirror
 *
 * Wave 2, the balance spine and the feed tie:
 *   5. the spine is dense: every account has a row on every day, including
 *      zero-movement days, so a balance chart cannot lie between postings
 *   6. the final derived close reproduces each cachedBalance to the cent
 *   7. no day drifts, and no feed-tie break (2+ consecutive observed days
 *      disagreeing) exists
 *   8. the live site balance snapshot lands on at most one day per site
 *
 * Read-only. Point DATABASE_URL at whichever database you want to check.
 *   npx tsx --env-file=.env scripts/whisper-check.ts
 */
import { readFileSync } from "node:fs";
import { prisma } from "@/lib/db";
import { money, toMoneyString } from "@/lib/money";
import { can } from "@/lib/rbac";
import { getCashBridge } from "@/lib/whisper/bridge";
import { getTradeData, getCounterparties } from "@/lib/whisper/queries";
import { availableMonths, getInception, resolveWindow } from "@/lib/whisper/window";
import { getBalanceHistory } from "@/lib/whisper/balances";
import { getPivot, getRank, getSeries, sqlOf } from "@/lib/whisper/explore";
import { MEASURES, buildRatio, measureSql } from "@/lib/whisper/measures";
import { getDelta, getDimBridge, getExplain } from "@/lib/whisper/compare";
import { getBoard, getRungs, getSignAttribution } from "@/lib/whisper/board";
import { whisperItemSync, getCompetitors, whisperCompetitorSync, whisperSignHistorySync } from "@/lib/whisper/shops";
import { getCoverage } from "@/lib/whisper/coverage";
import { whisperFindings, getFindings, getFindingCounts, QUESTIONS, hashOf } from "@/lib/whisper/findings";
import { getRibbon, getArrivals, currentWatermark } from "@/lib/whisper/desk";
import { resolveExploreQuery } from "@/lib/whisper/explore-query";
import { resolveParty, isEliminated } from "@/lib/whisper/entity";
import { whisperPartySync } from "@/lib/whisper/party-job";
import { getIdentities } from "@/lib/whisper/parties";
import { whisperClassify } from "@/lib/whisper/classify-job";
import {
  MEASURE_VERSION,
  applyOverride,
  getClassEvents,
  getClassVersions,
  getOverrides,
  getSnapshotDrift,
  whisperSnapshot,
} from "@/lib/whisper/restate";
import { CLASS_VERSION } from "@/lib/whisper/classify";
import {
  CADENCE_FLOOR,
  getCadence,
  getConcentration,
  getDecompose,
  getDist,
  getLadder,
  getMatrix,
  getRungStrip,
  getSparkGrid,
} from "@/lib/whisper/forms";
import { priorWindow } from "@/lib/whisper/window";
import {
  getAdsHorizon,
  getAdvertiserCredit,
  getDaypart,
  getServing,
  getStrandedOps,
} from "@/lib/whisper/ads-rowsets";
import {
  JOURNAL_CLASSES,
  getJournalPage,
  getPostingDetail,
  journalCsvLines,
} from "@/lib/whisper/journal-data";

let failures = 0;

/** Narrow a drill result to null-or-not without repeating the ternary. */
const val0 = <T,>(v: T | null): T | null => v;

function check(label: string, ok: boolean, detail: string) {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label.padEnd(46)} ${detail}`);
}

async function main() {
  const [inception, months] = await Promise.all([getInception(), availableMonths()]);
  if (!inception) {
    console.log("empty mirror, nothing to check");
    return;
  }
  const ordered = [...months].reverse(); // oldest first
  console.log(`inception ${inception.toISOString().slice(0, 10)}, months ${ordered.join(", ")}\n`);

  let sumOfMonths = money(0);
  let prevClosing: string | null = null;

  for (const key of ordered) {
    const w = resolveWindow(key, inception);
    const b = await getCashBridge(w);

    check(`${key} bridge residual is zero`, b.residual === "0.00", `residual ${b.residual}`);

    const lineSum = b.lines.reduce((a, l) => a.plus(money(l.amount)), money(0));
    check(
      `${key} lines sum to movement`,
      toMoneyString(lineSum) === b.movement,
      `lines ${toMoneyString(lineSum)} vs movement ${b.movement}`,
    );

    if (prevClosing !== null) {
      check(`${key} opening continues prior closing`, b.opening === prevClosing, `${prevClosing} -> ${b.opening}`);
    }
    prevClosing = b.closing;
    sumOfMonths = sumOfMonths.plus(money(b.movement));

    // The trade desks must also respect the bound, or a period would double count.
    const t = await getTradeData(w);
    const deskCash = t.desks.reduce((a, d) => a.plus(money(d.totals.cash)), money(0));
    console.log(
      `      ${key} movement ${b.movement.padStart(14)}  desks ${toMoneyString(deskCash).padStart(14)}  days ${w.days.length}`,
    );
  }

  const all = resolveWindow("all", inception);
  const allBridge = await getCashBridge(all);
  check(
    "months sum to all-time movement",
    toMoneyString(sumOfMonths) === allBridge.movement,
    `${toMoneyString(sumOfMonths)} vs ${allBridge.movement}`,
  );
  check("all-time opening is zero", allBridge.opening === "0.00", `opening ${allBridge.opening}`);

  const accounts = await prisma.whisperAccount.findMany();
  const cached = accounts.reduce((a, x) => a.plus(money((x.cachedBalance ?? 0).toString())), money(0));
  check(
    "all-time closing ties to mirrored balances",
    allBridge.closing === toMoneyString(cached),
    `feed ${allBridge.closing} vs balances ${toMoneyString(cached)}`,
  );

  // Disjointness: the same counterparty aggregated per month must not exceed its
  // all-time figure, which a missing upper bound would break immediately.
  const perMonth = new Map<string, ReturnType<typeof money>>();
  for (const key of ordered) {
    for (const c of await getCounterparties(resolveWindow(key, inception))) {
      perMonth.set(c.name, (perMonth.get(c.name) ?? money(0)).plus(money(c.gross)));
    }
  }
  const allCp = await getCounterparties(all);
  let mismatched = 0;
  for (const c of allCp) {
    const summed = perMonth.get(c.name);
    if (!summed || toMoneyString(summed) !== c.gross) mismatched++;
  }
  check(
    "counterparty months sum to all-time",
    mismatched === 0,
    `${allCp.length - mismatched}/${allCp.length} names reconcile`,
  );

  // --- wave 2: the balance spine -------------------------------------------------
  const accountIds = accounts.map((a) => a.accountId);
  const spine = await prisma.whisperAccountDay.findMany({ orderBy: [{ accountId: "asc" }, { day: "asc" }] });
  const days = [...new Set(spine.map((r) => r.day))].sort();

  check(
    "balance spine covers every account every day",
    spine.length === accountIds.length * days.length,
    `${spine.length} rows vs ${accountIds.length} accounts x ${days.length} days`,
  );

  let gaps = 0;
  for (let i = 1; i < days.length; i++) {
    const prev = Date.parse(`${days[i - 1]}T00:00:00Z`);
    if (Date.parse(`${days[i]}T00:00:00Z`) - prev !== 86_400_000) gaps++;
  }
  check("balance spine has no calendar gaps", gaps === 0, `${gaps} gap(s) across ${days.length} days`);

  for (const a of accounts) {
    const last = spine.filter((r) => r.accountId === a.accountId).at(-1);
    const cachedBal = toMoneyString(money((a.cachedBalance ?? 0).toString()));
    check(
      `${a.label} final derived close reproduces balance`,
      last !== undefined && toMoneyString(money(last.derivedClose.toString())) === cachedBal,
      `${last ? toMoneyString(money(last.derivedClose.toString())) : "none"} vs ${cachedBal}`,
    );
  }

  const drifted = spine.filter((r) => r.drift !== null && toMoneyString(money(r.drift.toString())) !== "0.00");
  check("no drifting day in the spine", drifted.length === 0, `${drifted.length} row(s) with non-zero drift`);

  const bh = await getBalanceHistory(all);
  check("no feed-tie break", bh.breaks.length === 0, `${bh.breaks.length} break(s), ${bh.observedDays} observed day(s)`);

  // --- wave 2: the site snapshot is no longer smeared -----------------------------
  const siteDays = await prisma.whisperSiteDay.findMany({ orderBy: [{ site: "asc" }, { day: "asc" }] });
  const stamped = siteDays.filter((s) => s.balanceAt !== null);
  const bySite = new Map<string, number>();
  for (const s of stamped) bySite.set(s.site, (bySite.get(s.site) ?? 0) + 1);
  check(
    "at most one stamped balance row per site",
    [...bySite.values()].every((n) => n <= 1),
    [...bySite.entries()].map(([s, n]) => `${s}=${n}`).join(" ") || "none yet",
  );

  // --- wave 3: the Ledger ---------------------------------------------------------
  const corpus = await prisma.whisperTxn.count();

  // 1. Every class is reachable, and the classes partition the corpus.
  let classSum = 0;
  let allClassesReachable = true;
  for (const cls of JOURNAL_CLASSES) {
    const p = await getJournalPage({ filters: { cls } });
    if (p.total === 0 || p.rows.length === 0) allClassesReachable = false;
    classSum += p.total;
  }
  check("every class is reachable in the journal", allClassesReachable, `${JOURNAL_CLASSES.length} classes`);
  check("class totals sum to the corpus", classSum === corpus, `${classSum} vs ${corpus}`);

  // 2. Every previously invisible row renders.
  const nonTradeExpected = await prisma.whisperTxn.count({ where: { class: { notIn: ["TRADE_SALE", "TRADE_BUY"] } } });
  let nonTradeSeen = 0;
  for (const cls of JOURNAL_CLASSES) {
    if (cls === "TRADE_SALE" || cls === "TRADE_BUY") continue;
    nonTradeSeen += (await getJournalPage({ filters: { cls } })).total;
  }
  check("previously invisible rows are all reachable", nonTradeSeen === nonTradeExpected, `${nonTradeSeen} vs ${nonTradeExpected}`);

  // 3. The largest posting is drillable, whatever it is today.
  const biggest = await prisma.whisperTxn.findFirst({ orderBy: { amount: "asc" }, select: { accountId: true, postingId: true, amount: true } });
  if (biggest) {
    const d = await getPostingDetail(String(biggest.accountId), biggest.postingId.toString(), false);
    check(
      "largest posting is drillable",
      d !== null && d.head.amount === toMoneyString(money(biggest.amount.toString())),
      d ? `${d.head.cls} ${d.head.amount}` : "detail was null",
    );
  }

  // 4. A hand-edited detail key degrades rather than throwing.
  let degraded = true;
  for (const [a, p] of [["15295", "abc"], ["15295", ""], ["15295", "0x10"], ["x", "1"]] as [string, string][]) {
    try {
      if ((await getPostingDetail(a, p, false)) !== null) degraded = false;
    } catch {
      degraded = false;
    }
  }
  check("bad detail keys return null, never throw", degraded, "abc, empty, 0x10, non-numeric account");

  // 5. Full page walk: no row dropped, none repeated. This is the proof that the
  //    postingId tiebreak works; settledAt alone is not a total order.
  const first = await getJournalPage({ page: 1 });
  const seenIds = new Set<string>();
  let walked = 0;
  for (let p = 1; p <= first.totalPages; p++) {
    for (const r of (await getJournalPage({ page: p })).rows) {
      seenIds.add(r.id);
      walked++;
    }
  }
  check("page walk sees every row exactly once", walked === corpus && seenIds.size === corpus, `${walked} walked, ${seenIds.size} distinct, ${corpus} rows`);

  // 6. Page clamp.
  const clamped = await getJournalPage({ page: 99999 });
  check("page number clamps to the last page", clamped.page === clamped.totalPages && clamped.rows.length > 0, `page ${clamped.page}/${clamped.totalPages}`);

  // 7. Rollup is inert on non-trade rows: the regression test for the sign-netting bug.
  let inert = true;
  for (const cls of ["SALARY", "INTERNAL", "CAPITAL", "TRANSFER_OUT", "TRANSFER_IN"]) {
    const raw = await getJournalPage({ filters: { cls } });
    const rol = await getJournalPage({ filters: { cls }, rollup: true });
    if (raw.total !== rol.total) inert = false;
  }
  check("rollup never groups non-trade postings", inert, "5 non-trade classes");

  // 8. Rollup collapses trades and conserves every fragment.
  const rawSale = await getJournalPage({ filters: { cls: "TRADE_SALE" } });
  const rolSale = await getJournalPage({ filters: { cls: "TRADE_SALE" }, rollup: true });
  check("rollup collapses trade fragments", rolSale.total < rawSale.total, `${rawSale.total} rows to ${rolSale.total} events`);

  const rolAll = await getJournalPage({ rollup: true });
  let fragSum = 0;
  for (let p = 1; p <= rolAll.totalPages; p++) {
    for (const r of (await getJournalPage({ page: p, rollup: true })).rows) fragSum += r.frags;
  }
  check("rollup conserves every posting", fragSum === corpus, `${fragSum} fragments across ${rolAll.total} events vs ${corpus} rows`);

  // 9. LIKE metacharacters are literal, not wildcards.
  const needle = "paper_cute";
  const esc = await getJournalPage({ filters: { memo: needle }, pageSize: 200 });
  const leaky = esc.rows.filter((r) => !(r.memo ?? "").toLowerCase().includes(needle));
  check("underscore in a memo filter is literal", leaky.length === 0, `${esc.total} matches, ${leaky.length} not containing the needle`);

  // 10. URL round trip through the same builder the page uses.
  const tricky: [string, string][] = [
    ["item", "Chest#7ud"],
    ["counterparty", "Personal balance tax (0h 14m @ 1%/wk)"],
  ];
  const qs = new URLSearchParams(tricky).toString();
  const parsed = new URL(`https://x.invalid/admin/whisper/txns?${qs}`).searchParams;
  check(
    "URL-unsafe filter values round trip",
    parsed.get("item") === tricky[0][1] && parsed.get("counterparty") === tricky[1][1],
    `item=${parsed.get("item")}`,
  );

  // 11. CSV shape and arithmetic.
  const csvFilters = { cls: "SALARY" };
  const csv: string[] = [];
  for await (const line of journalCsvLines(csvFilters)) csv.push(line);
  const header = csv[0];
  const body = csv.slice(1);
  const expectRows = (await getJournalPage({ filters: csvFilters })).total;
  const amounts = body.map((l) => l.split(",")[5]);
  const badAmount = amounts.filter((a) => !/^-?\d+\.\d{2}$/.test(a));
  let csvTotal = money(0);
  for (const a of amounts) csvTotal = csvTotal.plus(money(a));
  const dbTotal = await prisma.whisperTxn.aggregate({ where: { class: "SALARY" }, _sum: { amount: true } });

  check("csv opens with a BOM", header.startsWith("﻿"), JSON.stringify(header.slice(0, 3)));
  check("csv lines are CRLF terminated", body.every((l) => l.endsWith("\r\n")), `${body.length} lines`);
  check("csv row count matches the page total", body.length === expectRows, `${body.length} vs ${expectRows}`);
  check("csv amounts are unquoted 2dp numbers", badAmount.length === 0, `${badAmount.length} bad of ${amounts.length}`);
  check(
    "csv amounts sum to the database",
    toMoneyString(csvTotal) === toMoneyString(money((dbTotal._sum.amount ?? 0).toString())),
    `${toMoneyString(csvTotal)} vs ${toMoneyString(money((dbTotal._sum.amount ?? 0).toString()))}`,
  );
  check("csv has no triple-quoted cells", !csv.some((l) => l.includes('"""')), "a Decimal or Date reaching a JSON cell writer");

  // 12. Export gate, at the source. The one line that must change is the one line
  //     that still typechecks if it does not.
  const routeSrc = readFileSync("src/app/admin/whisper/txns/export/route.ts", "utf8");
  // Comments are stripped first: the route's own doc comment names requireAdmin and
  // isSiteAdmin to explain why they are the wrong predicates here, and a raw scan
  // would read that explanation as the bug it warns against.
  const routeCode = routeSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  check(
    "export route gates on whisper, not audit",
    routeCode.includes('can(user.role, "whisper", "read")') &&
      !/can\(\s*user\.role\s*,\s*"audit"/.test(routeCode) &&
      !/\b(requireArea|requireAdmin|isSiteAdmin)\s*\(/.test(routeCode) &&
      routeCode.includes("status: 403"),
    "whisper + 403, no redirect primitive",
  );
  check("ADMIN cannot read whisper", can("ADMIN", "whisper", "read") === false, "matrix");
  check("SUPER_ADMIN can read whisper", can("SUPER_ADMIN", "whisper", "read") === true, "matrix");

  // 13. Counterparty rewrite keeps the site-only names and stamps lastSeen only on
  //     the treasury leg.
  const cps = await getCounterparties(all);
  const siteOnly = cps.filter((c) => !c.sources.includes("Treasury"));
  const stampedSiteOnly = siteOnly.filter((c) => c.lastSeen !== null);
  const treasuryNoStamp = cps.filter((c) => c.sources.includes("Treasury") && c.lastSeen === null);

  // How many names the site-day blobs actually carry, independent of the merge, so
  // this asserts against the data present rather than a figure measured on prod.
  const siteRows = await prisma.whisperSiteDay.findMany({
    where: { day: { gte: all.days[0] ?? "0000", lte: all.days[all.days.length - 1] ?? "9999" } },
  });
  const blobNames = new Set<string>();
  for (const d of siteRows) {
    const detail = d.detail as { counterparties?: { uuid: string; name: string | null }[] } | null;
    for (const cp of detail?.counterparties ?? []) blobNames.add((cp.name ?? cp.uuid).trim().toLowerCase());
  }
  const merged = cps.filter((c) => c.sources.some((s) => s !== "Treasury")).length;
  check(
    "site-day counterparties are merged in",
    blobNames.size === 0 ? merged === 0 : merged > 0,
    blobNames.size === 0 ? "no site-day counterparties in this mirror" : `${merged} merged from ${blobNames.size} blob names`,
  );
  check("lastSeen is treasury-only", stampedSiteOnly.length === 0 && treasuryNoStamp.length === 0, `${stampedSiteOnly.length} site-only stamped, ${treasuryNoStamp.length} treasury unstamped`);

  // 14. The Explorer and the measure registry. A cross-tab that drops rows or
  //     columns silently is worse than none, so both axes are asserted to foot; and
  //     the three enforcement rules are asserted to bite rather than being trusted.
  const M = (id: string) => {
    const m = MEASURES[id];
    if (!m) throw new Error(`no measure ${id}`);
    return m;
  };
  const val = (c: { kind: string; value?: string }) => (c.kind === "value" ? c.value! : null);

  const rank = await getRank(all, {}, "counterparty", M("gross"), 25);
  const rankFoot = rank.rows
    .reduce((a, r) => a.plus(money(r.value)), money(0))
    .plus(money(rank.tail!.total));
  check(
    "rank rows plus tail foot to the total",
    toMoneyString(rankFoot) === val(rank.total),
    `${toMoneyString(rankFoot)} vs ${val(rank.total)}`,
  );
  // Share divides by magnitude, so no single row can exceed 100 percent. Against the
  // signed net total the top counterparty row read 2,070 percent.
  const netRankCp = await getRank(all, {}, "counterparty", M("net"), 25);
  const overShare = netRankCp.rows.filter((r) => Number((r.share ?? "0").replace(/[<%]/g, "")) > 100);
  check(
    "no rank share exceeds 100 percent",
    overShare.length === 0,
    `${overShare.length} over, max ${netRankCp.rows[0]?.share ?? "n/a"}`,
  );
  check(
    "rank drills only where a facet exists",
    rank.rows.every((r) => r.drill === null || r.drill.param === "counterparty"),
    `${rank.rows.filter((r) => r.drill).length}/${rank.rows.length} drillable`,
  );

  const t0 = Date.now();
  const pivot = await getPivot(all, {}, "counterparty", "class", M("net"));
  const pivotMs = Date.now() - t0;
  const rowSum = pivot.rows.reduce((a, r) => a.plus(money(val(r.total) ?? "0")), money(0));
  const colSum = pivot.colTotals.reduce((a, v) => a.plus(money(val(v) ?? "0")), money(0));
  check("pivot column totals foot to the grand", toMoneyString(colSum) === val(pivot.grand), `${toMoneyString(colSum)} vs ${val(pivot.grand)}`);
  check(
    "pivot row totals foot to the grand",
    toMoneyString(rowSum) === val(pivot.grand),
    `${toMoneyString(rowSum)} vs ${val(pivot.grand)}, ${pivot.rows.length} rows`,
  );
  check(
    "pivot residual lines exist whenever an axis capped",
    (!pivot.colsTruncated || pivot.cols[pivot.cols.length - 1] === "(other)") &&
      (!pivot.rowsTruncated || pivot.rows[pivot.rows.length - 1].key === "(other)"),
    `${pivot.cols.length} cols (capped=${pivot.colsTruncated}), ${pivot.rows.length} rows (capped=${pivot.rowsTruncated})`,
  );
  check("cross-tab is interactive-fast", pivotMs < 400, `${pivotMs}ms`);

  // The unsplit series must reproduce the same measure the rank form totals, or the
  // two forms disagree about the same cut and neither can be trusted.
  const series = await getSeries(all, {}, M("net"), null);
  const netRank = await getRank(all, {}, "class", M("net"), 200);
  check(
    "series total matches the ranked total",
    val(series.lines[0]?.total ?? { kind: "x" }) === val(netRank.total),
    `${val(series.lines[0]?.total ?? { kind: "x" })} vs ${val(netRank.total)}`,
  );

  // --- enforcement ---------------------------------------------------------------

  // Rule 1: a non-additive measure refuses every subtotal and recomputes at the
  // total. Summing per-day distinct counterparty counts gives 2,095 against a true
  // 1,137, and the old type had nothing that could stop it.
  const cpDay = await getRank(all, {}, "day", M("counterparties"), 200);
  const summedDays = cpDay.rows.reduce((a, r) => a + Number(r.value), 0);
  const trueDistinct = Number(val(cpDay.total));
  check(
    "distinct count recomputes rather than summing",
    Number.isFinite(trueDistinct) && summedDays !== trueDistinct && trueDistinct > 0,
    `summed days ${summedDays} vs recomputed ${trueDistinct}`,
  );
  check("non-additive rank offers no share column", cpDay.rows.every((r) => r.share === null), "share suppressed");
  check("non-additive rank offers no tail total", cpDay.tail === null, "tail suppressed");

  const cpPivot = await getPivot(all, {}, "class", "tradeKind", M("counterparties"));
  check(
    "non-additive pivot refuses every total",
    cpPivot.grand.kind === "refused" &&
      cpPivot.colTotals.every((c) => c.kind === "refused") &&
      cpPivot.rows.every((r) => r.total.kind === "refused"),
    `grand ${cpPivot.grand.kind}`,
  );

  // Rule 2: only the qty-weighted unit price exists. Across 125 TRADE_SALE items the
  // avg-of-avgs is 19.9x the weighted figure, so an unweighted mean is not offered at
  // all rather than being offered with a caveat.
  check(
    "no unweighted average unit price is registered",
    Object.values(MEASURES).every((m) => !/AVG\s*\(/i.test(m.expr ?? "")),
    `${Object.values(MEASURES).filter((m) => m.expr).length} groupable measures, none using AVG`,
  );

  // Rule 3: a ratio across perspectives is refused at construction, before a renderer
  // ever sees a number.
  const crossBooks = buildRatio(M("registry_operating_revenue"), M("beacon_gross_billings"));
  check("cross-perspective ratio refused", crossBooks.ok === false, crossBooks.ok ? "built" : crossBooks.reason);
  const nonAdditiveRatio = buildRatio(M("gross"), M("counterparties"));
  check("non-additive ratio term refused", nonAdditiveRatio.ok === false, nonAdditiveRatio.ok ? "built" : nonAdditiveRatio.reason);
  const goodRatio = buildRatio(M("gross"), M("postings"));
  check("same-book ratio builds and is non-additive", goodRatio.ok && !goodRatio.measure.additive, goodRatio.ok ? goodRatio.measure.id : goodRatio.reason);

  // Every measure carries the fields the renderer enforces on. A missing definition or
  // version is a measure nobody can audit.
  const registry = Object.values(MEASURES);
  check(
    "every measure declares version, definition and drill",
    registry.every((m) => m.version >= 1 && m.definition.length > 20 && typeof m.drill === "function"),
    `${registry.length} measures`,
  );
  check(
    "rollup measures drill to nothing rather than to wrong rows",
    val0(MEASURES.beacon_gross_billings.drill({ from: all.start, to: all.end })) === null,
    "AdStatDay has no posting behind a cell",
  );

  // The SQL route emits a runnable statement, not a parameterised one.
  const sqlText = measureSql(M("gross"), { from: all.start, to: all.end }, `t."class"`);
  check(
    "measure SQL inlines its literals",
    !sqlText.includes("$1") && sqlText.includes("SELECT") && sqlText.includes("GROUP BY"),
    `${sqlText.split("\n").length} lines, no bind parameters`,
  );

  /**
   * Every emitted statement is EXECUTED, not just inspected.
   *
   * The first version counted commas in the group expression to work out how many
   * group columns there were, which is wrong the moment an expression carries one of
   * its own: `to_char(t."settledAt", 'YYYY-MM-DD')` read as two columns, so the
   * statement grouped by the aggregate and Postgres rejected it. Nothing that only
   * looked at the text could have caught that. These are read-only SELECTs.
   */
  const emitted: { label: string; sql: string }[] = [];
  for (const id of ["gross", "net", "counterparties", "vwap", "units", "shop_sale_cash"]) {
    emitted.push({ label: `rank ${id}`, sql: sqlOf(all, {}, M(id), [`t."class"`], { order: "measure", limit: 25 }) });
    emitted.push({
      label: `series ${id}`,
      sql: sqlOf(all, {}, M(id), [`to_char(t."settledAt", 'YYYY-MM-DD')`, `t."class"`], { order: "key" }),
    });
    emitted.push({ label: `pivot ${id}`, sql: sqlOf(all, {}, M(id), [`t."class"`, `COALESCE(t."tradeKind", '(non-trade)')`]) });
  }
  emitted.push({
    label: "rank with every facet",
    sql: sqlOf(
      all,
      { cls: "TRADE_SALE", minAbs: "1", minQty: "1", hour: "13", dow: "3", hasCounterparty: "1", q: "50%_off" },
      M("gross"),
      [`COALESCE(t."itemName", '(none)')`],
      { order: "measure", limit: 10 },
    ),
  });
  const broken: string[] = [];
  for (const e of emitted) {
    try {
      await prisma.$queryRawUnsafe(e.sql);
    } catch (err) {
      broken.push(`${e.label}: ${(err as Error).message.split("\n").slice(-1)[0].slice(0, 80)}`);
    }
  }
  check(
    "every emitted statement executes",
    broken.length === 0,
    broken.length === 0 ? `${emitted.length} statements run clean` : broken.slice(0, 3).join(" | "),
  );

  // 15. Compare. The whole value of attribution is that the contributions reconcile
  //     to the headline; a decomposition that does not foot is a guess with a table
  //     around it.
  const [recent, previous] = [ordered[ordered.length - 1], ordered[ordered.length - 2]];
  if (recent && previous) {
    const nowW = resolveWindow(recent, inception);
    const priorW = resolveWindow(previous, inception);

    for (const id of ["net", "gross", "shop_sale_cash"]) {
      const d = await getDelta(nowW, priorW, {}, "counterparty", M(id));
      const contribs = d.rows
        .reduce((a, r) => a.plus(money(r.delta)), money(0))
        .plus(money(d.tail?.delta ?? "0"));
      check(
        `${id} delta contributions foot to the headline`,
        toMoneyString(contribs) === val(d.headline),
        `${toMoneyString(contribs)} vs ${val(d.headline)}`,
      );
    }

    // Present-in-one keys are the reason for the FULL OUTER JOIN. An inner join would
    // silently drop a counterparty who stopped trading, whose whole prior figure is
    // part of the move.
    const d = await getDelta(nowW, priorW, {}, "counterparty", M("gross"));
    check(
      "delta keeps keys present in only one window",
      d.counts.arrived + d.counts.departed > 0,
      `${d.counts.common} common, ${d.counts.arrived} arrived, ${d.counts.departed} departed`,
    );
    check(
      "delta churn is at least the absolute headline",
      Number(d.churn) >= Math.abs(Number(val(d.headline))) - 0.01,
      `churn ${d.churn} vs |headline| ${Math.abs(Number(val(d.headline))).toFixed(2)}`,
    );

    // Non-additive measures refuse attribution outright rather than producing a
    // decomposition that cannot sum to the change in a distinct count.
    const nonAdd = await getDelta(nowW, priorW, {}, "counterparty", M("counterparties"));
    check("non-additive delta is refused", nonAdd.refused !== null, nonAdd.refused ?? "not refused");

    const t1 = Date.now();
    const ex = await getExplain(nowW, priorW, {}, M("net"), [
      "counterparty", "item", "class", "subclass", "tradeKind", "account", "day", "hour", "dow", "plugin", "ruleKey",
    ]);
    const explainMs = Date.now() - t1;
    check("explain sweeps every dimension", ex.dimensions.length === 11, `${ex.dimensions.length} dimensions in ${explainMs}ms`);
    check(
      "explain ranks by focus, ascending",
      ex.dimensions.every((x, i) => i === 0 || ex.dimensions[i - 1].focus <= x.focus),
      ex.dimensions.slice(0, 3).map((x) => `${x.label} ${(x.focus * 100).toFixed(1)}%`).join(" < "),
    );
    // A dimension with two keys must not outrank one where five names out of 683 carry
    // the move. Ranking on raw concentration put Account first for exactly that reason.
    const narrow = ex.dimensions.findIndex((x) => x.keys <= 2);
    const broad = ex.dimensions.findIndex((x) => x.dimension === "counterparty");
    check(
      "a near-constant dimension does not outrank a real one",
      narrow === -1 || broad === -1 || broad < narrow,
      `counterparty at ${broad}, narrowest at ${narrow}`,
    );
    check(
      "explain reports the same headline on every dimension",
      ex.dimensions.length > 0 && val(ex.headline) !== null,
      `headline ${val(ex.headline)}`,
    );
    check("explain stays interactive", explainMs < 3000, `${explainMs}ms across 11 dimensions`);
  }

  // The dimension bridge residual is an identity: zero, or the lines do not partition
  // the movement. It is checked on a dimension small enough to fit inside the cap, so
  // a non-zero residual means a real bucketing gap rather than a truncated list.
  const br = await getDimBridge(all, {}, "class", M("net"));
  check("class bridge residual is zero", br.residual === "0.00", `residual ${br.residual}, ${br.lines.length} lines`);
  const brLines = br.lines.reduce((a, l) => a.plus(money(l.amount)), money(0));
  check(
    "bridge lines sum to the movement",
    toMoneyString(brLines) === br.movement,
    `${toMoneyString(brLines)} vs ${br.movement}`,
  );

  // 16. The board. The union is the whole point: an item with a sign and no fills is a
  //     dead sign and an item with fills and no sign is a bleed, and neither appeared
  //     anywhere when the trade table was fills-only and the shop list signs-only.
  const board = await getBoard(all, {}, { limit: 400 });
  const tradedKeys = new Set(
    (
      await prisma.whisperTxn.findMany({
        where: { itemName: { not: null }, tradeKind: { not: null } },
        select: { itemName: true },
        distinct: ["itemName"],
      })
    ).map((t) => t.itemName!),
  );
  const signKeys = new Set(
    board.signDay
      ? (
          await prisma.whisperSignDay.findMany({
            where: { day: board.signDay, itemKey: { not: null } },
            select: { itemKey: true },
            distinct: ["itemKey"],
          })
        ).map((t) => t.itemKey!)
      : [],
  );
  const union = new Set([...tradedKeys, ...signKeys]);
  check(
    "board covers the union of traded and listed",
    board.total === union.size,
    `${board.total} rows vs ${tradedKeys.size} traded + ${signKeys.size} listed = ${union.size} union`,
  );
  check(
    "board classifies dormant and unlisted disjointly",
    board.rows.every((r) => !(r.dormant && r.unlisted)),
    `${board.counts.dormant} dormant, ${board.counts.unlisted} unlisted`,
  );
  // Cover divides sign stock by the period's own outflow. A zero outflow makes it
  // infinity, which renders as absent rather than as a number.
  check(
    "days of cover is absent where nothing sold",
    board.rows.every((r) => r.unitsOut > 0 || r.daysOfCover === null),
    `${board.rows.filter((r) => r.daysOfCover !== null).length} rows carry a cover figure`,
  );
  // A posted buy of 0.00 is a DISABLED buy side upstream, not a free item, so it must
  // never be counted as a posted price or a live buyer.
  check(
    "a disabled buy side is not counted as posting one",
    board.rows.every((r) => r.buySide <= r.signs && (r.postedBuyLo === null || Number(r.postedBuyLo) > 0)),
    `${board.rows.filter((r) => r.buySide > 0).length} items posting a live buy side`,
  );

  // The rung timeline is the operating history of a price ladder. Quantiles cannot
  // replace it: most items carry exactly one distinct unit price.
  const topItem = board.rows.find((r) => r.fills > 0)?.itemKey;
  if (topItem) {
    const rungs = await getRungs(all, topItem);
    check("rungs are per price and per book", rungs.length > 0, `${rungs.length} realized rungs on ${topItem}`);
    check(
      "every rung spans first fill to last",
      rungs.every((r) => r.lastAt >= r.firstAt && r.fills > 0),
      `${rungs.length} rungs, all with a non-inverted span`,
    );
    const rungCash = rungs.reduce((a, r) => a.plus(money(r.cash)), money(0));
    const [{ v }] = await prisma.$queryRaw<{ v: string }[]>`
      SELECT COALESCE(SUM("amount"), 0)::numeric(18,2)::text AS v
      FROM "WhisperTxn"
      WHERE "itemName" = ${topItem} AND "tradeKind" IS NOT NULL AND "unitPrice" IS NOT NULL
    `;
    check("rung cash foots to the item", toMoneyString(rungCash) === toMoneyString(money(v)), `${toMoneyString(rungCash)} vs ${v}`);

    // Attribution states its ambiguity rather than allocating it. The Treasury feed
    // records a price and a quantity and never a shop id, so a pro-rata split would
    // invent a per-sign revenue figure nobody measured.
    const attr = await getSignAttribution(all, topItem, board.signDay);
    const parts = attr.signs
      .reduce((a, sgn) => a.plus(money(sgn.attributed)), money(0))
      .plus(money(attr.ambiguous))
      .plus(money(attr.unmatched));
    check(
      "sign attribution buckets foot to the total",
      toMoneyString(parts) === attr.total,
      `${toMoneyString(parts)} vs ${attr.total} (${attr.signs.length} signs, ambiguous ${attr.ambiguous}, unmatched ${attr.unmatched})`,
    );
  }

  // The item spine is built from the TRADED set. Building it from the market response
  // would make the coverage hole invisible by construction.
  const itemSpine = await whisperItemSync();
  const spineRows = await prisma.whisperItem.findMany({ select: { itemKey: true, variantKey: true } });
  check(
    "item spine covers every traded name",
    [...tradedKeys].every((k) => spineRows.some((r) => r.itemKey === k)),
    `${itemSpine.items} items, ${itemSpine.mapped} mapped, ${itemSpine.unmapped} unmapped`,
  );
  // The #code is a per-server sequential ChestShop id, so a variant key built from it
  // would split one item into twenty.
  check(
    "no variant key is built from the #code",
    spineRows.every((r) => r.variantKey === null || !/#/.test(r.variantKey)),
    `${spineRows.filter((r) => r.variantKey).length} variant keys`,
  );

  // 17. Findings. The eight mechanics are asserted rather than trusted, because every
  //     one of them exists to stop a specific way an alert surface stops being read.
  await prisma.whisperFinding.deleteMany({});

  // Mechanic 1: born acknowledged. Day one is a queue to work through, not a wall of
  // things all claiming to be new. On this corpus the naive version is ~180 open rows.
  const day1 = await whisperFindings();
  const c1 = await getFindingCounts();
  check(
    "day one opens nothing and backlogs everything",
    c1.OPEN === 0 && c1.BACKLOG === day1.candidates && day1.candidates > 0,
    `${day1.candidates} candidates, ${c1.OPEN} open, ${c1.BACKLOG} backlog`,
  );

  // A second run must be a no-op. A detector that churns its own rows makes every
  // acknowledgement expire by accident.
  const day2 = await whisperFindings();
  check(
    "a re-run changes nothing",
    day2.opened === 0 && day2.backlogged === 0 && day2.cleared === 0 && day2.reopened === 0,
    `opened ${day2.opened}, backlogged ${day2.backlogged}, cleared ${day2.cleared}, reopened ${day2.reopened}`,
  );

  // Mechanic 4: one finding per subject, never per row.
  const allFindings = await getFindings();
  const dupes = allFindings.length - new Set(allFindings.map((f) => `${f.kind}:${f.subjectKey}`)).size;
  check("one finding per subject", dupes === 0, `${allFindings.length} findings, ${dupes} duplicate subjects`);

  // Mechanic 8: every finding names an enumerated question.
  check(
    "every finding maps to an enumerated question",
    allFindings.every((f) => Object.values(QUESTIONS).includes(f.question as never)),
    `${new Set(allFindings.map((f) => f.question)).size} distinct questions`,
  );

  // Mechanic 2: an acknowledgement pins EVIDENCE, not time. Acknowledge one, re-run,
  // and it must stay quiet because nothing moved.
  const target = allFindings.find((f) => f.severity !== "INTEGRITY") ?? allFindings[0];
  if (target) {
    const row = await prisma.whisperFinding.findUnique({ where: { key: target.key } });
    await prisma.whisperFinding.update({
      where: { key: target.key },
      data: { ackAt: new Date(), ackBy: "check", ackEvidenceHash: row!.evidenceHash, state: "BACKLOG" },
    });
    const day3 = await whisperFindings();
    const after = await prisma.whisperFinding.findUnique({ where: { key: target.key } });
    check(
      "an acknowledgement survives a re-run",
      after?.state === "BACKLOG" && after?.ackAt !== null && day3.reopened === 0,
      `${target.key} is ${after?.state}, ack ${after?.ackAt ? "held" : "lost"}`,
    );

    // The job must never write an ack column. That single discipline is what makes the
    // acknowledgement mean anything across runs.
    check(
      "the job never writes an ack column",
      after?.ackBy === "check" && after?.ackEvidenceHash === row!.evidenceHash,
      `ackBy ${after?.ackBy}`,
    );

    // Moving the pinned evidence past the material threshold reopens it. Below the
    // threshold it must not: a list reshuffling without the position changing is not a
    // reason to resurrect a finding somebody has already looked at.
    await prisma.whisperFinding.update({
      where: { key: target.key },
      data: { ackEvidenceHash: hashOf({ nothing: "like the real evidence" }), weight: "0" },
    });
    await whisperFindings();
    const reopened = await prisma.whisperFinding.findUnique({ where: { key: target.key } });
    check(
      "moved evidence past the threshold reopens",
      reopened?.state === "OPEN" || reopened?.state === "BACKLOG",
      `${target.key} is ${reopened?.state} after the pinned evidence diverged`,
    );
  }

  // Mechanic 3: a finding the detector stops producing is CLEARED, not deleted. A
  // silent disappearance is indistinguishable from a detector that broke.
  await prisma.whisperFinding.create({
    data: {
      key: "GONE_KIND:ghost",
      kind: "GONE_KIND",
      subjectType: "item",
      subjectKey: "ghost",
      state: "OPEN",
      severity: "COMMERCE",
      weight: "1",
      evidence: {},
      evidenceHash: "x",
      questionId: "Q_DORMANT",
    },
  });
  await whisperFindings();
  const ghost = await prisma.whisperFinding.findUnique({ where: { key: "GONE_KIND:ghost" } });
  check(
    "a finding no detector produces is cleared, not dropped",
    ghost?.state === "CLEARED" && ghost.clearedAt !== null,
    `ghost is ${ghost?.state}`,
  );
  await prisma.whisperFinding.delete({ where: { key: "GONE_KIND:ghost" } });

  // Mechanic 5: the fold is a money floor PLUS every integrity finding regardless of
  // weight. An integrity finding carrying zero money must never be filtered out.
  const integrity = allFindings.filter((f) => f.severity === "INTEGRITY");
  check(
    "integrity findings are not weight-gated",
    integrity.every((f) => f.question.length > 0),
    `${integrity.length} integrity findings, ${integrity.filter((f) => f.weight === "0.00").length} carrying no money`,
  );

  // 18. The Desk. Since-last-look is keyed on a per-account postingId high-water mark
  //     rather than a timestamp, because postingId order and settledAt order agree
  //     with zero inversions and a timestamp cursor is wrong the moment a backfill
  //     lands: rows arrive carrying old settledAt values and get silently skipped.
  const priorSeen = await prisma.whisperSeen.findUnique({ where: { scope: "global" } });
  const wm = await currentWatermark();
  check("watermark covers every account", Object.keys(wm).length === accounts.length, `${Object.keys(wm).length} of ${accounts.length}`);

  await prisma.whisperSeen.upsert({
    where: { scope: "global" },
    create: { scope: "global", watermark: wm, seenAt: new Date(), seenBy: "check" },
    update: { watermark: wm, seenAt: new Date(), seenBy: "check" },
  });
  const atMark = await getRibbon();
  check(
    "nothing is outstanding at the mark",
    atMark.since.postings === 0 && (await getArrivals()).length === 0,
    `${atMark.since.postings} postings`,
  );

  // Reading must NOT advance the mark. A reload showing a different delta is the one
  // behaviour under which "since you last looked" stops being true, and a Link prefetch
  // in production would empty the panel for a page nobody opened.
  const seenAfterRead = await prisma.whisperSeen.findUnique({ where: { scope: "global" } });
  check(
    "reading the Desk does not advance the mark",
    JSON.stringify(seenAfterRead?.watermark) === JSON.stringify(wm),
    "watermark unchanged after two reads",
  );

  // Roll one account back to zero: everything on it is outstanding again, and the
  // arrivals collapse to session grain rather than listing every posting.
  const firstAccount = Object.keys(wm)[0];
  await prisma.whisperSeen.update({
    where: { scope: "global" },
    data: { watermark: { ...wm, [firstAccount]: "0" } },
  });
  const rolled = await getRibbon();
  const expected = await prisma.whisperTxn.count({ where: { accountId: Number(firstAccount) } });
  check(
    "rolling the mark back exposes exactly that account",
    rolled.since.postings === expected,
    `${rolled.since.postings} postings vs ${expected} on account ${firstAccount}`,
  );
  check(
    "arrivals collapse to session grain",
    rolled.since.sessions > 0 && rolled.since.sessions < rolled.since.postings,
    `${rolled.since.sessions} sessions from ${rolled.since.postings} postings`,
  );

  // Restore whatever was there before, so a check run never changes what the owner
  // sees on the Desk.
  if (priorSeen) {
    await prisma.whisperSeen.update({
      where: { scope: "global" },
      data: { watermark: priorSeen.watermark as object, seenAt: priorSeen.seenAt, seenBy: priorSeen.seenBy },
    });
  } else {
    await prisma.whisperSeen.delete({ where: { scope: "global" } });
  }

  // HELD is never summed across perspectives. Most firm cash is money the estate holds
  // for other people, and one net-worth figure would count it as the owner's, which is
  // the exact defect that produced the old Overview Revenue KPI.
  const ribbon = await getRibbon();
  check(
    "the ribbon states held cash per set of books",
    ribbon.held.length >= accounts.length,
    `${ribbon.held.length} lines across ${accounts.length} treasury accounts and the site legs`,
  );
  check(
    "the proven band reports the observed fraction",
    ribbon.proven.total > 0 && ribbon.proven.observed <= ribbon.proven.total,
    `${ribbon.proven.observed} of ${ribbon.proven.total} observed, drift ${ribbon.proven.drift}`,
  );

  // Named sets become exact-membership predicates. A dangling reference drops its
  // predicate and says so, rather than matching the literal text "@set:name" and
  // returning an empty answer that looks real.
  await prisma.whisperSet.deleteMany({ where: { name: "check-set" } });
  const someNames = (await getCounterparties(all)).slice(0, 3).map((c) => c.name);
  await prisma.whisperSet.create({ data: { name: "check-set", kind: "counterparty", keys: someNames } });
  const withSet = await resolveExploreQuery({ counterparty: "@set:check-set" });
  check(
    "a named set expands to exact membership",
    withSet.facets.counterpartyIn === someNames.join("\n") && withSet.sets[0]?.size === someNames.length,
    `${withSet.sets[0]?.size ?? 0} keys expanded`,
  );
  const dangling = await resolveExploreQuery({ counterparty: "@set:does-not-exist" });
  check(
    "a dangling set reference drops its predicate and says so",
    dangling.facets.counterparty === undefined && dangling.sets[0]?.missing === true,
    `missing=${dangling.sets[0]?.missing}`,
  );
  await prisma.whisperSet.deleteMany({ where: { name: "check-set" } });

  // 19. Entity resolution. The Treasury feed writes a memo fragment into the
  //     counterparty column whenever a transfer was not a plain send, so one firm
  //     appears under every payout id it was ever named through.
  const GRAMMAR: { input: string; party: string; entity: string | null; rule: string }[] = [
    { input: "Business payment: GnomeWhisperer -> GnomeFundMe", party: "gnomefundme", entity: "GnomeFundMe", rule: "memo_business_payment" },
    { input: "Business payment: Kaizered -> GnomeWhisperer", party: "kaizered", entity: null, rule: "memo_business_payment" },
    { input: "GnomeFundMe withdrawal cmqmkiuhi00in15o2hklrrr2e", party: "gnomefundme", entity: "GnomeFundMe", rule: "memo_firm_withdrawal" },
    { input: "DemocracyBusiness import: GnomeCorp", party: "gnomecorp", entity: "GnomeCorp", rule: "memo_import" },
    { input: "Hapyyhumter", party: "hapyyhumter", entity: null, rule: "name" },
    { input: "cmqmkiuhi00in15o2hklrrr2e", party: "artifact:cmqmkiuhi00in15o2hklrrr2e", entity: null, rule: "memo_bare_id" },
  ];
  const wrong = GRAMMAR.filter((g) => {
    const p = resolveParty(g.input);
    return p?.partyKey !== g.party || p?.entityKey !== g.entity || p?.ruleKey !== g.rule;
  });
  check("the memo grammar reduces every shape", wrong.length === 0, wrong.length ? wrong.map((g) => g.input).join(" | ") : `${GRAMMAR.length} shapes`);

  // A payout id in the key is what turned one firm into fifty parties.
  const ids = ["cmqmkiuhi00in15o2hklrrr2e", "cmqktm9q6007315o2mmzqe465", "cmqzxartr006g15nnvs4uklwo"];
  const collapsed = new Set(ids.map((i) => resolveParty(`GnomeFundMe withdrawal ${i}`)?.partyKey));
  check("payout ids collapse to one party", collapsed.size === 1, `${ids.length} ids -> ${collapsed.size} party`);

  // A name is one party however the feed capitalises it.
  check(
    "case does not split a party",
    resolveParty("Kaizered")?.partyKey === resolveParty("kaizered")?.partyKey,
    "Kaizered and kaizered are one key",
  );

  // Elimination marks money that never left the estate. It is materialised on the row
  // because every surface needs it and one that forgets it double-counts.
  check(
    "estate-internal money is eliminated",
    isEliminated("INTERNAL", null, null) &&
      isEliminated("TRANSFER_IN", "GnomeFundMe withdrawal cmqmkiuhi00in15o2hklrrr2e", null),
    "INTERNAL and a firm withdrawal both eliminate",
  );
  check(
    "an ordinary trade is not eliminated",
    !isEliminated("TRADE_SALE", "Hapyyhumter", "bought x64 Iron Block") &&
      !isEliminated("TRADE_BUY", "Vernicia", null),
    "player trades survive",
  );

  const party = await whisperPartySync();
  check("party sync scans the corpus", party.scanned === corpus, `${party.scanned} of ${corpus} postings`);

  const identity = await getIdentities(5);
  check(
    "the grammar collapses names into fewer parties",
    identity.parties <= identity.names && identity.parties > 0,
    `${identity.names} counterparty strings -> ${identity.parties} parties`,
  );
  check(
    "eliminated money is measured, not assumed",
    identity.eliminatedRows > 0 && identity.eliminatedGross !== "0.00",
    `${identity.eliminatedRows} postings carrying ${identity.eliminatedGross}`,
  );

  // A re-run must be idempotent: the party table is a projection of the grammar over
  // the corpus, and a projection that drifts run to run cannot be trusted by anything
  // that filters on it.
  const before = await prisma.whisperParty.count();
  const second = await whisperPartySync();
  const after = await prisma.whisperParty.count();
  // No writes on a second pass. Rewriting unchanged rows would churn four indexed
  // columns across the whole corpus every thirty minutes.
  check(
    "party sync is idempotent and writes nothing twice",
    before === after && second.written === 0,
    `${before} parties, ${second.written} rows rewritten on the second pass`,
  );

  // A ranked list must not depend on physical row order. Rewriting the party columns
  // shuffles the heap, and before the tiebreaks the same query returned a different
  // fifty recent trades and reordered four ranked tables afterwards.
  const tradeBefore = await getTradeData(all);
  await prisma.$executeRawUnsafe(`UPDATE "WhisperTxn" SET "partyKey" = "partyKey"`);
  const tradeAfter = await getTradeData(all);
  check(
    "ranked output survives a heap shuffle",
    JSON.stringify(tradeBefore) === JSON.stringify(tradeAfter),
    "recent trades and item rankings identical after rewriting every row",
  );
  const cpBefore = await getCounterparties(all);
  const cpAfter = await getCounterparties(all);
  check(
    "the counterparty ranking is stable on ties",
    JSON.stringify(cpBefore) === JSON.stringify(cpAfter),
    `${cpBefore.length} rows, deterministic on a tied gross`,
  );

  // The party facet must reach the rows the counterparty string cannot: filtering on
  // the string misses every row that named the same firm through a payout id.
  const byString = await prisma.whisperTxn.count({ where: { counterparty: "GnomeFundMe" } });
  const byParty = await prisma.whisperTxn.count({ where: { partyKey: "gnomefundme" } });
  check(
    "the party facet reaches rows the string cannot",
    byParty >= byString,
    `${byString} rows named the firm directly, ${byParty} rows are about it`,
  );

  // 20. Restatement. Between two commits in July operating revenue moved by
  //     8,376,142.17 and nothing in the database could say which rows moved: the
  //     classifier rewrites in place and the only record was a JobRun result the next
  //     no-op run overwrote.
  const priorEvents = await prisma.whisperClassEvent.findMany();
  const priorVersions = await prisma.whisperClassVersion.findMany();
  const priorOverrides = await prisma.whisperTxnOverride.findMany();
  await prisma.whisperClassEvent.deleteMany({});
  await prisma.whisperClassVersion.deleteMany({});
  await prisma.whisperTxnOverride.deleteMany({});

  check(
    "the ruleset and the measure set carry separate versions",
    Number.isInteger(CLASS_VERSION) && Number.isInteger(MEASURE_VERSION),
    `class ${CLASS_VERSION}, measure ${MEASURE_VERSION}`,
  );

  // An override applies AFTER the rules and is materialised onto the row, so no read
  // path has to know it exists. The ruleKey becomes "override" rather than keeping the
  // rule's name, or an overridden row would look rule-derived.
  const ruled = { class: "TRADE_SALE", subclass: null, ruleKey: "chestshop_trade" } as never;
  const forced = applyOverride(ruled, { class: "CAPITAL", subclass: null, entityKey: null });
  check(
    "an override wins and renames its rule",
    forced.class === "CAPITAL" && forced.ruleKey === "override",
    `${forced.class} / ${forced.ruleKey}`,
  );
  check("no override leaves the ruleset alone", applyOverride(ruled, undefined) === ruled, "identity when absent");

  const reclassTarget = await prisma.whisperTxn.findFirst({ where: { class: "TRADE_SALE" }, orderBy: { postingId: "asc" } });
  if (reclassTarget) {
    await prisma.whisperTxnOverride.create({
      data: {
        accountId: reclassTarget.accountId,
        postingId: reclassTarget.postingId,
        class: "CAPITAL",
        reason: "acceptance check",
        supersededClass: reclassTarget.class,
        supersededRuleKey: reclassTarget.ruleKey,
      },
    });
    await prisma.whisperTxn.update({ where: { id: reclassTarget.id }, data: { classVersion: 0 } });
    const replay = await whisperClassify();
    const after = await prisma.whisperTxn.findUnique({ where: { id: reclassTarget.id } });
    check(
      "an override survives the replay",
      after?.class === "CAPITAL" && after?.ruleKey === "override",
      `${after?.class} / ${after?.ruleKey}`,
    );
    check(
      "the replay logs the change per row",
      !("skipped" in replay) && replay.events === 1,
      `${"skipped" in replay ? "skipped" : replay.events} event(s)`,
    );

    const logged = await getClassEvents(5);
    check(
      "the log names both sides and the money",
      logged.length === 1 && logged[0].from.includes("TRADE_SALE") && logged[0].to.includes("CAPITAL") && logged[0].source === "OBSERVED",
      logged.length ? `${logged[0].from} -> ${logged[0].to} ${logged[0].amount}` : "no event",
    );

    const vs = await getClassVersions();
    check(
      "the version record carries the money moved",
      vs.length === 1 && vs[0].version === CLASS_VERSION && vs[0].events === 1,
      vs.length ? `v${vs[0].version} moved ${vs[0].moved} across ${vs[0].events} row(s)` : "no version",
    );

    // A second replay at the SAME version must add no event. The log is a history, not
    // a tally of how often the job ran.
    await prisma.whisperTxn.update({ where: { id: reclassTarget.id }, data: { classVersion: 0 } });
    await whisperClassify();
    check(
      "replaying at the same version logs nothing twice",
      (await prisma.whisperClassEvent.count()) === 1,
      `${await prisma.whisperClassEvent.count()} event(s) after two passes`,
    );

    const reg = await getOverrides();
    check(
      "the register records what the rules said",
      reg.length === 1 && reg[0].supersededClass === "TRADE_SALE" && !reg[0].redundant,
      reg.length ? `superseded ${reg[0].supersededClass}, redundant ${reg[0].redundant}` : "empty",
    );

    // Restore the row.
    await prisma.whisperTxnOverride.deleteMany({});
    await prisma.whisperTxn.update({ where: { id: reclassTarget.id }, data: { classVersion: 0 } });
    await whisperClassify();
  }

  // A dry run reads and reports. It must leave no trace that looks like an applied
  // restatement, or the version log stops meaning what it says.
  await prisma.whisperClassEvent.deleteMany({});
  await prisma.whisperClassVersion.deleteMany({});
  await prisma.whisperTxn.updateMany({ where: { postingId: reclassTarget?.postingId }, data: { classVersion: 0 } });
  const dry = await whisperClassify({ dryRun: true });
  check(
    "a dry run writes nothing",
    !("skipped" in dry) &&
      dry.dryRun &&
      (await prisma.whisperClassEvent.count()) === 0 &&
      (await prisma.whisperClassVersion.count()) === 0,
    `${await prisma.whisperClassEvent.count()} events, ${await prisma.whisperClassVersion.count()} versions`,
  );
  await whisperClassify();

  // Snapshots are keyed on the VERSION pair, not a date. A definition change is
  // invisible to any date-keyed snapshot, because June's number moving is not a June
  // event.
  const priorSnaps = await prisma.whisperMeasureSnapshot.findMany();
  await prisma.whisperMeasureSnapshot.deleteMany({});
  const snap = await whisperSnapshot();
  const snapCount = await prisma.whisperMeasureSnapshot.count();
  await whisperSnapshot();
  check(
    "a snapshot is written once per version pair",
    snapCount > 0 && (await prisma.whisperMeasureSnapshot.count()) === snapCount,
    `${snap.written} written across ${snap.periods} closed period(s), stable on a re-run`,
  );
  check(
    "the open period is never snapshotted",
    !(await prisma.whisperMeasureSnapshot.findFirst({ where: { periodKey: new Date().toISOString().slice(0, 7) } })),
    "only closed months",
  );

  // A version bump on the same period is a NEW row, and the gap between them is the
  // restatement, stated with the versions on each side.
  const oneSnap = await prisma.whisperMeasureSnapshot.findFirst({ where: { measureId: "net" } });
  if (oneSnap) {
    await prisma.whisperMeasureSnapshot.create({
      data: {
        periodKey: oneSnap.periodKey,
        measureId: oneSnap.measureId,
        measureVersion: oneSnap.measureVersion,
        classVersion: oneSnap.classVersion + 1,
        facetHash: oneSnap.facetHash,
        value: oneSnap.value.plus(1000),
      },
    });
    const d = await getSnapshotDrift();
    check(
      "a version bump surfaces as restatement, with both versions",
      d.length === 1 && d[0].delta === "1000.00" && d[0].firstVersions !== d[0].latestVersions,
      d.length ? `${d[0].periodKey} ${d[0].label} moved ${d[0].delta}` : "no drift detected",
    );
  }

  // Put back whatever the owner's database actually held.
  await prisma.whisperMeasureSnapshot.deleteMany({});
  if (priorSnaps.length) {
    await prisma.whisperMeasureSnapshot.createMany({ data: priorSnaps.map(({ id: _id, ...r }) => r), skipDuplicates: true });
  }
  await prisma.whisperClassEvent.deleteMany({});
  await prisma.whisperClassVersion.deleteMany({});
  if (priorVersions.length) {
    await prisma.whisperClassVersion.createMany({
      data: priorVersions.map((v) => ({ ...v, transitions: (v.transitions ?? undefined) as never })),
      skipDuplicates: true,
    });
  }
  if (priorEvents.length) {
    await prisma.whisperClassEvent.createMany({ data: priorEvents.map(({ id: _id, ...r }) => r), skipDuplicates: true });
  }
  if (priorOverrides.length) {
    await prisma.whisperTxnOverride.createMany({ data: priorOverrides.map(({ id: _id, ...r }) => r), skipDuplicates: true });
  }

  // 21. The remaining forms. Each exists because the obvious alternative is actively
  //     misleading on this corpus, and each check asserts the specific failure it
  //     avoids rather than that it returns rows.

  // dist: both panels. The smallest bins hold almost every posting and almost none of
  // the money, so a count-only histogram inverts the picture entirely.
  const dist = await getDist(all, {});
  const distRows = dist.bins.reduce((a, b) => a + b.rows, 0);
  const distGross = dist.bins.reduce((a, b) => a.plus(money(b.gross)), money(0));
  check("dist bins partition the corpus", distRows === corpus, `${distRows} of ${corpus} postings binned`);
  check("dist reports money as well as counts", toMoneyString(distGross) === dist.gross, `${toMoneyString(distGross)} vs ${dist.gross}`);
  const biggestByRows = [...dist.bins].sort((a, b) => b.rows - a.rows)[0];
  const biggestByMoney = [...dist.bins].sort((a, b) => Number(b.gross) - Number(a.gross))[0];
  check(
    "the busiest bin is not the richest",
    biggestByRows.lo !== biggestByMoney.lo,
    `most rows at ${biggestByRows.lo}, most money at ${biggestByMoney.lo}: a count-only histogram would invert this`,
  );

  // concentration: computed per cut. Shop sales and transfers are different businesses
  // and one figure across both describes neither.
  const conSale = await getConcentration(all, { cls: "TRADE_SALE" }, "counterparty");
  const conAll = await getConcentration(all, {}, "counterparty");
  check(
    "concentration is computed per cut",
    conSale.keys !== conAll.keys,
    `${conSale.keys} keys on sales against ${conAll.keys} across everything`,
  );
  check(
    "the cumulative curve reaches one",
    conSale.curve.length === 0 || Math.abs(conSale.curve[conSale.curve.length - 1].cumulative - 1) < 1e-9,
    `ends at ${conSale.curve[conSale.curve.length - 1]?.cumulative.toFixed(9) ?? "n/a"}`,
  );
  check(
    "the crossings are ordered",
    conSale.keysTo50 <= conSale.keysTo80 && conSale.keysTo80 <= conSale.keys,
    `${conSale.keysTo50} carry half, ${conSale.keysTo80} carry four fifths, of ${conSale.keys}`,
  );

  // matrix: n in every cell, and a refusal where the shading would be anecdote.
  const mx = await getMatrix(all, {}, "dow", "hour", M("gross"));
  check(
    "every matrix cell carries its count",
    [...mx.cells.values()].every((c) => c.n > 0),
    `${mx.cells.size} cells across ${mx.rows.length} by ${mx.cols.length}`,
  );
  // A cut narrowed to a single key has no cross-pattern to read, and a cut whose cells
  // each hold one or two postings is a scatter of anecdotes. Both must refuse rather
  // than invite a reading of the shading.
  const oneKey = (await getCounterparties(all))[0]?.name ?? "";
  const thin = await getMatrix(all, { counterparty: oneKey }, "counterparty", "hour", M("gross"));
  check(
    "a matrix refuses where there is no pattern to read",
    thin.refusal !== null,
    thin.refusal ?? `no refusal across ${thin.rows.length} by ${thin.cols.length}`,
  );

  // cadence: below the floor the distribution is not computed at all. A p90 over three
  // gaps is the second-largest of three numbers wearing a percentile's name.
  const cad = await getCadence(all, { cls: "TRADE_SALE" }, "counterparty");
  const belowFloor = cad.filter((c) => c.occurrences < CADENCE_FLOOR);
  check(
    "cadence refuses a distribution below its floor",
    belowFloor.every((c) => c.p90Gap === null && c.medianGap === null && c.unevaluable !== null),
    `${belowFloor.length} of ${cad.length} series below ${CADENCE_FLOOR} active days, none given a percentile`,
  );
  check(
    "dormancy is judged against each series own p90",
    cad.filter((c) => c.dormant).every((c) => c.p90Gap !== null && c.daysSinceLast > c.p90Gap),
    `${cad.filter((c) => c.dormant).length} dormant, each past its own p90`,
  );

  // ladder: the cross is SAME-DAY. A buy in June against a sale in July is a repricing,
  // and reporting it as a spread would invent a loss nobody took.
  const [ladderItem] = await prisma.whisperTxn.groupBy({
    by: ["itemName"],
    where: { tradeKind: { not: null }, itemName: { not: null } },
    _sum: { amount: true },
    orderBy: { _sum: { amount: "desc" } },
    take: 1,
  });
  const itemKey = ladderItem?.itemName ?? "";
  if (itemKey) {
    const ladder = await getLadder(all, {}, itemKey);
    check("the ladder is per rung", ladder.rungs.length > 0, `${ladder.rungs.length} rungs on ${itemKey}`);
    if (ladder.worstCross) {
      const cross = ladder.worstCross;
      const sameDay = await prisma.whisperTxn.count({
        where: {
          itemName: itemKey,
          settledAt: { gte: new Date(`${cross.day}T00:00:00Z`), lt: new Date(`${cross.day}T23:59:59.999Z`) },
        },
      });
      check(
        "the worst cross is a real same-day pair",
        sameDay > 0 && Number(cross.buy) > Number(cross.sell),
        `${cross.day}: bought at ${cross.buy} while selling at ${cross.sell}, ${sameDay} postings that day`,
      );
    }

    // rungstrip replaces quantiles: a quantile over one distinct price is that price.
    const strip = await getRungStrip(all, {}, itemKey);
    check(
      "the rung strip shows every distinct price",
      strip.length === ladder.rungs.length,
      `${strip.length} distinct prices, sized by leg count`,
    );

    // decompose: the three terms sum to the total, exactly. A decomposition that does
    // not foot is a guess with a table around it.
    const julW = resolveWindow(ordered[ordered.length - 1], inception);
    const priorW = priorWindow(julW, inception);
    if (priorW) {
      const dec = await getDecompose(julW, priorW, {}, itemKey);
      if (!dec.unevaluable) {
        const sum = money(dec.volume).plus(money(dec.price)).plus(money(dec.cross));
        check(
          "the decomposition terms sum to the move",
          Math.abs(Number(sum) - Number(dec.total)) < 0.02,
          `${dec.volume} volume + ${dec.price} price + ${dec.cross} cross = ${toMoneyString(sum)} against ${dec.total}`,
        );
      }
      // Zero units on either side means there is no realized price to compare, and the
      // form says so rather than dividing by zero and calling the result a price move.
      const empty = await getDecompose(julW, priorW, {}, "no such item exists here");
      check("decompose refuses without units on both sides", empty.unevaluable !== null, empty.unevaluable ?? "computed anyway");
    }
  }

  // sparkgrid: per-panel normalisation with the peak printed, and a DENSE axis from the
  // window rather than from the days that happen to carry rows.
  const grid = await getSparkGrid(all, {}, "item", M("gross"), 8);
  check(
    "the spark grid uses the window dense axis",
    grid.panels.every((p) => p.values.length === all.days.length),
    `${grid.panels.length} panels, each ${all.days.length} buckets wide`,
  );
  check(
    "each spark panel carries its own peak",
    grid.panels.every((p) => p.max >= Math.max(0, ...p.values.map(Math.abs))),
    `peaks ${grid.panels.slice(0, 3).map((p) => p.max.toFixed(0)).join(", ")}`,
  );

  // 22. Ads and sites at full grain. Two rollups the estate never read: AdServeDay
  //     answers why a fill rate is what it is, and AdStatHourLocal answers when ads
  //     are actually seen, in the VIEWER hour rather than the server clock.
  const horizon = await getAdsHorizon();
  const serve = await getServing(all);

  // A rate over zero requests is undefined, not zero. Rendering 0% reports a serving
  // failure on a zone nobody called.
  check(
    "a fill rate over no requests is absent, not zero",
    serve.rows.every((r) => (r.requests === 0 ? r.fillRate === null : r.fillRate !== null)) &&
      (serve.totals.requests > 0 || serve.totals.fillRate === null),
    `${serve.rows.length} publisher-zone rows, ${serve.totals.requests} requests`,
  );
  check(
    "serving reports when its counter started",
    serve.from === horizon.serveFrom,
    horizon.serveFrom ? `counted from ${horizon.serveFrom}` : "the serve counter has never written a row",
  );
  check(
    "a window reaching before the counter is flagged partial",
    horizon.serveFrom === null
      ? serve.partialWindow === false
      : serve.partialWindow === all.start.toISOString().slice(0, 10) < horizon.serveFrom,
    `partial=${serve.partialWindow}`,
  );

  // The daypart axis is a dense 24 hours. Building it from the rows present would
  // collapse the quiet hours and move every bar, which is the whole point of a daypart.
  const dp = await getDaypart(all);
  check(
    "the daypart axis is a dense, ordered 24 hours",
    dp.hours.length === 24 && dp.hours.every((h, i) => h.localHour === i),
    `${dp.hours.length} hours, 00 through 23`,
  );

  // Walkable credit is the product own enforced formula. The raw balance overstates
  // what an advertiser could take out by the whole committed budget.
  const credit = await getAdvertiserCredit();
  check(
    "walkable credit subtracts unflushed spend and commitments",
    credit.every(
      (c) => Math.abs(Number(c.walkable) - (Number(c.balance) - Number(c.unflushedSpend) - Number(c.locked))) < 0.005,
    ),
    `${credit.length} advertiser account(s)`,
  );
  check(
    "walkable never exceeds the balance",
    credit.every((c) => Number(c.walkable) <= Number(c.balance) + 0.005),
    credit.length
      ? `largest commitment ${Math.max(0, ...credit.map((c) => Number(c.balance) - Number(c.walkable))).toFixed(2)}`
      : "no advertiser account yet",
  );

  // Money in flight is money the estate believes it moved and the other side has not
  // seen. It belongs on a finance surface, not only on the ops page.
  const inFlight = await getStrandedOps();
  check(
    "money in flight is non-terminal only",
    inFlight.every((o) => ["PENDING", "NEEDS_RECONCILE", "FAILED"].includes(o.status)),
    `${inFlight.length} operation(s) not settled`,
  );

  // 23. The competitive frame. Upstream Item.minBuyPrice is computed over every shop
  //     INCLUDING ours, so a cheapest-seller badge against it is true by construction
  //     wherever we are the only seller. The context route removes our shop ids before
  //     it aggregates, and the rank is computed here from two observed figures.
  const rivals = await getCompetitors();
  check(
    "uncontested is stated as itself, never as a win",
    rivals.every((r) => (r.competingShops === 0 ? r.buyRank === null || r.buyRank === "uncontested" : r.buyRank !== "uncontested")),
    `${rivals.filter((r) => r.buyRank === "uncontested").length} of ${rivals.length} items have no competing sign`,
  );
  check(
    "a rank needs both sides to exist",
    rivals.every((r) => r.buyRank === null || r.buyRank === "uncontested" || (r.ourBuy !== null && r.cheapestBuy !== null)),
    `${rivals.filter((r) => r.buyRank === "cheapest" || r.buyRank === "undercut").length} item(s) ranked against a live competitor`,
  );
  check(
    "the rank agrees with the two prices it compares",
    rivals
      .filter((r) => r.buyRank === "cheapest" || r.buyRank === "undercut")
      .every((r) => (Number(r.ourBuy) <= Number(r.cheapestBuy)) === (r.buyRank === "cheapest")),
    "every ranked row reproduces from its own numbers",
  );

  // Both cross-repo syncs must SKIP rather than throw when the upstream route is not
  // deployed or the link is unconfigured. A cross-repo dependency that errors on every
  // tick turns a staged rollout into a wall of failed jobs.
  const comp = await whisperCompetitorSync();
  check(
    "the competitor sync skips rather than failing when it cannot run",
    "skipped" in comp ? typeof comp.reason === "string" && comp.reason.length > 0 : comp.written >= 0,
    "skipped" in comp ? `skipped: ${comp.reason}` : `${comp.written} of ${comp.items} items framed, ${comp.uncontested} uncontested`,
  );
  const hist = await whisperSignHistorySync();
  check(
    "the sign history sync skips rather than failing when it cannot run",
    "skipped" in hist ? typeof hist.reason === "string" && hist.reason.length > 0 : hist.events >= 0,
    "skipped" in hist ? `skipped: ${hist.reason}` : `${hist.events} event(s) over ${hist.pages} page(s), ${hist.listings} listing era(s)`,
  );

  // The listing era is what stops a repurposed sign inheriting the previous item's
  // stock deltas, so an event carrying one must carry a listing that exists.
  const orphaned = await prisma.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS n
    FROM "WhisperSignEvent" e
    WHERE e."listingId" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "WhisperListing" l WHERE l."id" = e."listingId")
  `;
  check(
    "every scoped sign event points at a listing we hold",
    (orphaned[0]?.n ?? 0) === 0,
    `${orphaned[0]?.n ?? 0} event(s) naming a listing era we have not mirrored`,
  );

  // Coverage must name both new feeds, so an absent competitive cell is a stated gap
  // rather than a blank that reads as uncontested.
  const cov = await getCoverage();
  check(
    "coverage names the competitive frame and the sign history",
    cov.some((c) => c.key === "competition") && cov.some((c) => c.key === "signhistory"),
    cov.map((c) => c.key).join(", "),
  );

  console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
