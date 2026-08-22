import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Worker freshness probe for the estate monitor.
 *
 * gnomepay-worker was unmonitored: the site entry carries money:false and had no
 * ingest path, so nothing watched it. The whisper balance spine and the
 * classification replay both depend on it, and a dead worker would have shown only
 * as a stale pill on a page nobody is required to open.
 *
 * Deliberately NOT shaped like the GnomeStats ingest probe, which reports three
 * named crawl watermarks. This reports a generic job roster, so any app can expose
 * it and the monitor needs one check rather than one per app.
 *
 * Public and unauthenticated, like /api/health: it carries job names, ages and an
 * ok flag, never a balance, a counterparty or an amount.
 */

/**
 * The jobs whose staleness is worth paging on, with a generous ceiling: several
 * multiples of the poller cadence, so an ordinary slow tick or a single failure and
 * retry never fires. MUST be kept in step with the cadences in src/worker/poller.ts;
 * a job listed here that no longer runs reads as permanently stale, which is the
 * safe direction.
 */
const WATCHED: { name: string; maxAgeSeconds: number }[] = [
  { name: "ingestDeposits", maxAgeSeconds: 30 * 60 }, // runs every 1m
  { name: "reconcileMoneyOps", maxAgeSeconds: 30 * 60 }, // every 2m
  { name: "whisperTreasurySync", maxAgeSeconds: 60 * 60 }, // every 5m
  { name: "whisperClassify", maxAgeSeconds: 3 * 60 * 60 }, // every 30m
  // The rest of the whisper roster. Until now whisperSiteSync, whisperMarketSync and
  // whisperDetect could die with no external signal at all: their figures kept
  // rendering as ordinary numbers and nothing anywhere said the feed behind them had
  // stopped.
  { name: "whisperSignSync", maxAgeSeconds: 60 * 60 }, // every 5m
  { name: "whisperItemSync", maxAgeSeconds: 6 * 60 * 60 }, // every 1h
  { name: "whisperSiteSync", maxAgeSeconds: 6 * 60 * 60 }, // every 1h
  { name: "whisperMarketSync", maxAgeSeconds: 24 * 60 * 60 }, // every 6h
  { name: "whisperDetect", maxAgeSeconds: 24 * 60 * 60 }, // every 6h
  { name: "whisperFindings", maxAgeSeconds: 90 * 60 }, // every 15m
];

export async function GET() {
  const rows = await prisma.jobRun.findMany({
    where: { name: { in: WATCHED.map((w) => w.name) } },
    select: { name: true, ok: true, lastSuccessAt: true, lastError: true },
  });
  const byName = new Map(rows.map((r) => [r.name, r]));
  const now = Date.now();

  const jobs = WATCHED.map((w) => {
    const r = byName.get(w.name);
    // lastSuccessAt, never lastFinishedAt: the latter is written on failures too, so
    // a job failing every minute would report as one minute old.
    const ageSeconds = r?.lastSuccessAt ? Math.max(0, Math.round((now - r.lastSuccessAt.getTime()) / 1000)) : null;
    return {
      name: w.name,
      ageSeconds,
      maxAgeSeconds: w.maxAgeSeconds,
      ok: r?.ok ?? false,
      // A job that has never succeeded is stale. A missing row means the worker has
      // not completed a first pass since deploy, which is also stale.
      stale: ageSeconds === null || ageSeconds > w.maxAgeSeconds,
      lastError: r?.lastError ? r.lastError.slice(0, 200) : null,
    };
  });

  const stale = jobs.some((j) => j.stale);
  const worstAgeSeconds = jobs.reduce<number | null>(
    (a, j) => (j.ageSeconds === null ? a : a === null ? j.ageSeconds : Math.max(a, j.ageSeconds)),
    null,
  );

  return NextResponse.json({
    ok: !stale,
    stale,
    worstAgeSeconds,
    jobs,
  });
}
