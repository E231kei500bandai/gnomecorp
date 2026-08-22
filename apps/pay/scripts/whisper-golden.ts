/**
 * Golden-output harness for the GnomeWhisper read layer.
 *
 * Wave 4 replaces six module-level membership literals and three query engines with
 * one measure registry. That port is worth nothing if it moves a number, and every
 * figure in the area passes through these functions, so this dumps all of them for a
 * fixed set of periods and the port is gated on a byte-identical diff.
 *
 * Capture before the change, capture after, compare:
 *   npx tsx --env-file=.env scripts/whisper-golden.ts before.json
 *   npx tsx --env-file=.env scripts/whisper-golden.ts after.json
 *   npx tsx --env-file=.env scripts/whisper-golden.ts --diff before.json after.json
 *
 * Read-only. Deliberately runs against a static mirror: with the worker stopped, the
 * only moving parts are wall-clock stamps, which are normalised out below.
 */
import { writeFileSync, readFileSync } from "node:fs";
import { prisma } from "@/lib/db";
import { getCashBridge } from "@/lib/whisper/bridge";
import { getBalanceHistory } from "@/lib/whisper/balances";
import { getAdsRevenue, getCounterparties, getNetPosition, getTradeData, getWhisperOverview, getRecurring } from "@/lib/whisper/queries";
import { getJournalPage, getPostingDetail } from "@/lib/whisper/journal-data";
import { getInception, resolveWindow } from "@/lib/whisper/window";

const PERIODS = ["2026-05", "2026-06", "2026-07", "all"];

/** Wall-clock stamps are not part of the contract under test. Everything else,
 *  including every money string, is. */
function stable(_k: string, v: unknown): unknown {
  if (v instanceof Date) return "<date>";
  return v;
}

async function capture() {
  const inception = await getInception();
  const out: Record<string, unknown> = {};

  for (const key of PERIODS) {
    const w = resolveWindow(key, inception);
    const [overview, trade, cps, ads, bridge, balances] = await Promise.all([
      getWhisperOverview(w),
      getTradeData(w),
      getCounterparties(w),
      getAdsRevenue(w),
      getCashBridge(w),
      getBalanceHistory(w),
    ]);
    out[`${key}/overview`] = overview;
    out[`${key}/trade`] = trade;
    out[`${key}/counterparties`] = cps;
    out[`${key}/ads`] = ads;
    out[`${key}/bridge`] = bridge;
    out[`${key}/balances`] = balances;
    out[`${key}/window`] = { days: w.days, partial: w.partial, empty: w.empty, label: w.period.label };
  }

  out["netPosition"] = await getNetPosition();
  out["recurring"] = await getRecurring();

  // The journal, across both modes, several sorts and a deep page, so an ordering
  // or paging regression shows up as a diff rather than as a shrug.
  for (const rollup of [false, true]) {
    for (const sort of ["time", "amount", "class", "item"]) {
      for (const dir of ["asc", "desc"]) {
        const p = await getJournalPage({ sort, dir, rollup, page: 1 });
        out[`journal/${rollup ? "events" : "raw"}/${sort}/${dir}`] = p;
      }
    }
    out[`journal/${rollup ? "events" : "raw"}/deep`] = await getJournalPage({ rollup, page: 7 });
  }
  for (const cls of ["TRADE_SALE", "TRADE_BUY", "SALARY", "INTERNAL", "CAPITAL", "TRANSFER_OUT", "TRANSFER_IN"]) {
    out[`journal/class/${cls}`] = await getJournalPage({ filters: { cls } });
  }
  const biggest = await prisma.whisperTxn.findFirst({ orderBy: { amount: "asc" }, select: { accountId: true, postingId: true } });
  if (biggest) out["journal/detail"] = await getPostingDetail(String(biggest.accountId), biggest.postingId.toString(), false);

  return out;
}

function diff(aPath: string, bPath: string) {
  const a = JSON.parse(readFileSync(aPath, "utf8")) as Record<string, unknown>;
  const b = JSON.parse(readFileSync(bPath, "utf8")) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  let bad = 0;
  for (const k of keys) {
    const x = JSON.stringify(a[k]);
    const y = JSON.stringify(b[k]);
    if (x !== y) {
      bad++;
      console.log(`DIFF ${k}`);
      if (x === undefined) console.log("  missing in before");
      else if (y === undefined) console.log("  missing in after");
      else {
        // First divergence, with a little context either side.
        let i = 0;
        while (i < x.length && i < y.length && x[i] === y[i]) i++;
        console.log(`  at ${i}`);
        console.log(`  before: ...${x.slice(Math.max(0, i - 60), i + 60)}`);
        console.log(`  after:  ...${y.slice(Math.max(0, i - 60), i + 60)}`);
      }
    }
  }
  console.log(bad === 0 ? `\ngolden diff clean across ${keys.length} outputs` : `\n${bad} of ${keys.length} outputs CHANGED`);
  process.exitCode = bad === 0 ? 0 : 1;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--diff") {
    diff(args[1], args[2]);
    return;
  }
  const target = args[0] ?? "golden.json";
  const snap = await capture();
  writeFileSync(target, JSON.stringify(snap, stable, 1));
  console.log(`wrote ${target}, ${Object.keys(snap).length} outputs`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
