import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money, toMoneyString, type Money } from "@/lib/money";
import { publisherCostRows } from "./measures";
import type { WhisperWindow } from "./window";

/**
 * The ads rollups at their own grain.
 *
 * `getAdsRevenue` states billings and cost and stops. Two tables that answer the
 * questions it cannot are referenced nowhere in the estate: `AdServeDay` holds
 * requests against fills per publisher and zone, so "why is my fill rate what it is"
 * has never been answerable; `AdStatHourLocal` holds viewer-local daypart, so "when do
 * my ads actually get seen" has never been asked.
 *
 * Every figure here carries `drill: null` by construction. These are rollups written
 * per impression; no posting sits behind a cell, so nothing offers to open one.
 *
 * The fill columns render ABSENT before the day the counter started, never zero. A
 * zero fill rate on a day nobody was counting is a fabricated failure.
 */

const S = (d: Money) => toMoneyString(d);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Where each counter genuinely begins. Anything earlier is unmeasured, not empty. */
export interface AdsHorizon {
  statFrom: string | null;
  serveFrom: string | null;
  hourFrom: string | null;
}

export async function getAdsHorizon(): Promise<AdsHorizon> {
  const [stat, serve, hour] = await Promise.all([
    prisma.adStatDay.findFirst({ orderBy: { day: "asc" }, select: { day: true } }),
    prisma.adServeDay.findFirst({ orderBy: { day: "asc" }, select: { day: true } }),
    prisma.adStatHourLocal.findFirst({ orderBy: { day: "asc" }, select: { day: true } }),
  ]);
  return { statFrom: stat?.day ?? null, serveFrom: serve?.day ?? null, hourFrom: hour?.day ?? null };
}

// --- serving ----------------------------------------------------------------------

export interface ServeRow {
  publisherId: string;
  zone: string;
  requests: number;
  paidFills: number;
  houseFills: number;
  noFills: number;
  beaconRejects: number;
  /** Null before the counter existed, so an unmeasured period is distinguishable from
   *  a period where nothing filled. */
  fillRate: number | null;
  houseRate: number | null;
}

export interface ServeResult {
  rows: ServeRow[];
  totals: ServeRow;
  /** True when the window starts before the serve counter did, so the rates on screen
   *  cover less than the period named at the top of the page. */
  partialWindow: boolean;
  from: string | null;
}

export async function getServing(w: WhisperWindow): Promise<ServeResult> {
  const horizon = await getAdsHorizon();
  const start = dayOf(w.start);
  const end = dayOf(w.end);

  const rows = await prisma.adServeDay.groupBy({
    by: ["publisherId", "zone"],
    where: { day: { gte: start, lt: end } },
    _sum: { requests: true, paidFills: true, houseFills: true, noFills: true, beaconRejects: true },
  });

  const shape = (r: {
    publisherId: string;
    zone: string;
    requests: number;
    paidFills: number;
    houseFills: number;
    noFills: number;
    beaconRejects: number;
  }): ServeRow => ({
    ...r,
    // A rate over zero requests is not zero, it is undefined. Rendering it as 0%
    // reports a serving failure on a zone nobody called.
    fillRate: r.requests > 0 ? r.paidFills / r.requests : null,
    houseRate: r.requests > 0 ? r.houseFills / r.requests : null,
  });

  const built = rows.map((r) =>
    shape({
      publisherId: r.publisherId,
      zone: r.zone,
      requests: r._sum.requests ?? 0,
      paidFills: r._sum.paidFills ?? 0,
      houseFills: r._sum.houseFills ?? 0,
      noFills: r._sum.noFills ?? 0,
      beaconRejects: r._sum.beaconRejects ?? 0,
    }),
  );

  const sum = built.reduce(
    (a, r) => ({
      publisherId: "all",
      zone: "all",
      requests: a.requests + r.requests,
      paidFills: a.paidFills + r.paidFills,
      houseFills: a.houseFills + r.houseFills,
      noFills: a.noFills + r.noFills,
      beaconRejects: a.beaconRejects + r.beaconRejects,
    }),
    { publisherId: "all", zone: "all", requests: 0, paidFills: 0, houseFills: 0, noFills: 0, beaconRejects: 0 },
  );

  return {
    rows: built.sort((a, b) => b.requests - a.requests),
    totals: shape(sum),
    partialWindow: horizon.serveFrom !== null && start < horizon.serveFrom,
    from: horizon.serveFrom,
  };
}

// --- daypart ------------------------------------------------------------------------

export interface DaypartHour {
  localHour: number;
  impressions: number;
  clicks: number;
  spend: string;
}

/**
 * When ads are actually seen, in the VIEWER's local hour rather than UTC.
 *
 * The distinction matters: a UTC daypart over a player base spread across time zones
 * describes the server's clock, not anybody's evening.
 */
export async function getDaypart(w: WhisperWindow, campaignId?: string): Promise<{ hours: DaypartHour[]; from: string | null }> {
  const horizon = await getAdsHorizon();
  const rows = await prisma.adStatHourLocal.groupBy({
    by: ["localHour"],
    where: {
      day: { gte: dayOf(w.start), lt: dayOf(w.end) },
      ...(campaignId ? { campaignId } : {}),
    },
    _sum: { impressions: true, clicks: true, spend: true },
  });
  const byHour = new Map(rows.map((r) => [r.localHour, r]));
  // A dense 24-hour axis. Building it from the rows present would collapse the quiet
  // hours and move every bar, which is the whole point of a daypart.
  const hours = Array.from({ length: 24 }, (_, h) => {
    const r = byHour.get(h);
    return {
      localHour: h,
      impressions: r?._sum.impressions ?? 0,
      clicks: r?._sum.clicks ?? 0,
      spend: S(money((r?._sum.spend ?? 0).toString())),
    };
  });
  return { hours, from: horizon.hourFrom };
}

// --- advertiser credit ----------------------------------------------------------------

export interface AdvertiserCredit {
  accountId: string;
  /** The canonical Minecraft identity the account funds from. */
  ownerName: string | null;
  balance: string;
  unflushedSpend: string;
  /** Budget still committed to funded campaigns. */
  locked: string;
  /** balance - unflushedSpend - locked. The product's OWN enforced formula, read from
   *  the same shape the withdrawal path checks, so the figure on screen is the figure
   *  the button would allow. */
  walkable: string;
  campaigns: number;
}

/**
 * What advertisers are holding, and how much of it they could actually take out.
 *
 * Rendering the raw balance as "advertiser funds" would overstate what is withdrawable
 * by the whole committed budget, and the withdrawal path already enforces the real
 * number. Restating the formula here rather than reusing its shape is how the two
 * would come to disagree.
 */
export async function getAdvertiserCredit(): Promise<AdvertiserCredit[]> {
  const accounts = await prisma.adAccount.findMany({ orderBy: { balance: "desc" } });
  const out: AdvertiserCredit[] = [];

  for (const acct of accounts) {
    const funded = await prisma.campaign.findMany({
      where: { accountId: acct.id, status: { in: ["ACTIVE", "PAUSED"] } },
      select: { totalBudget: true, spentTotal: true },
    });
    let locked = money(0);
    for (const c of funded) {
      const remaining = money(c.totalBudget.toString()).minus(money(c.spentTotal.toString()));
      if (remaining.gt(0)) locked = locked.plus(remaining);
    }
    const balance = money(acct.balance.toString());
    const unflushed = money(acct.unflushedSpend.toString());
    out.push({
      accountId: acct.id,
      // The account is keyed on the canonical MC identity, not a name column, so the
      // owner is resolved through that rather than guessed at.
      ownerName: acct.identityId,
      balance: S(balance),
      unflushedSpend: S(unflushed),
      locked: S(locked),
      walkable: S(balance.minus(unflushed).minus(locked)),
      campaigns: funded.length,
    });
  }
  return out;
}

// --- reconcile series and stranded money ops ------------------------------------------

export interface ReconcilePoint {
  at: Date;
  /** The Beacon surplus at that hour. Named drift on the screen only where it is one. */
  drift: string;
  solvent: boolean;
  driftCount: number;
}

export async function getAdsReconcileSeries(w: WhisperWindow): Promise<ReconcilePoint[]> {
  const rows = await prisma.adReconcileSnapshot.findMany({
    where: { at: { gte: w.start, lt: w.end } },
    orderBy: { at: "asc" },
  });
  // The snapshot stores the surplus and a drift COUNT, not a drift amount: solvency is
  // the invariant, and the surplus is what moves when it breaks.
  return rows.map((r) => ({ at: r.at, drift: S(money(r.surplus.toString())), solvent: r.solvent, driftCount: r.driftCount }));
}

export interface StrandedOp {
  id: string;
  kind: string;
  status: string;
  amount: string;
  createdAt: Date;
  ageHours: number;
  lastError: string | null;
}

/**
 * Money operations that have not reached a terminal state.
 *
 * A stranded op is money the estate believes it has moved and the other side has not
 * seen, and the only place it currently shows is the ops page, which nobody opens
 * looking at their own finances.
 */
export async function getStrandedOps(): Promise<StrandedOp[]> {
  const rows = await prisma.moneyOp.findMany({
    where: { status: { in: ["PENDING", "NEEDS_RECONCILE", "FAILED"] } },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  const now = Date.now();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    amount: S(money(r.amount.toString())),
    createdAt: r.createdAt,
    ageHours: Math.floor((now - r.createdAt.getTime()) / 3_600_000),
    lastError: r.error ?? null,
  }));
}

export { publisherCostRows };

// --- firm cash ---------------------------------------------------------------------

/**
 * Firm treasury cash, observed rather than derived.
 *
 * Read through the PUBLIC balance endpoint, which takes no token, so custody-per-site
 * stays intact: this never touches another firm's credentials. Cash only. There is no
 * own-funds column, because the claim-type split arrives from each site's own ledger
 * and is empty on every backfilled day; deriving one would assert a split nobody
 * measured.
 *
 * A failed read leaves the day absent rather than writing a zero. A zero balance and
 * an unreachable endpoint are different facts, and only one of them is about money.
 */
export async function whisperFirmSync(): Promise<{
  accounts: number;
  written: number;
  failed: number;
  /** Why the failures failed. A count with no reason is a fact nobody can act on, and
   *  the first prod run reported 4 of 4 failed with nothing saying why. */
  reasons: string[];
}> {
  const { dcapi } = await import("@/lib/dcapi/client");
  const { env } = await import("@/lib/env");
  const accounts = env.whisperAccounts();
  const extra = [
    { label: "GnomeBeacon", accountId: Number(process.env.ADS_DEPOSIT_ACCOUNT_ID ?? 0) },
    { label: "GnomePay", accountId: Number(process.env.FIRM_ACCOUNT_ID ?? 0) },
  ].filter((a) => a.accountId > 0);

  const targets = [
    ...accounts.map((a) => ({ label: a.label, accountId: a.accountId })),
    ...extra.filter((e) => !accounts.some((a) => a.accountId === e.accountId)),
  ];

  const now = new Date();
  const day = dayOf(now);
  let written = 0;
  let failed = 0;
  const reasons: string[] = [];

  for (const t of targets) {
    try {
      // The client returns an ENVELOPE, { data, rateLimit }. Reading the envelope as
      // the payload reported four of four reads as carrying no balance.
      const { data } = await dcapi.getBalance(t.accountId);
      const balance = (data as { balance?: string | number | null } | null)?.balance;
      if (balance === null || balance === undefined) {
        failed++;
        reasons.push(`${t.label}: response carried no balance`);
        continue;
      }
      const row = { treasuryCash: money(String(balance)).toString(), label: t.label, observedAt: now };
      await prisma.whisperFirmDay.upsert({
        where: { accountId_day: { accountId: t.accountId, day } },
        create: { accountId: t.accountId, day, ...row },
        update: row,
      });
      written++;
    } catch (err) {
      // Absent, not zero. An unreachable endpoint is not a balance of nothing, and the
      // reason is recorded rather than swallowed: a bare failure count is something
      // nobody can act on.
      failed++;
      reasons.push(`${t.label}: ${err instanceof Error ? err.message.slice(0, 120) : "unknown error"}`);
    }
  }
  return { accounts: targets.length, written, failed, reasons: reasons.slice(0, 6) };
}

export interface FirmCashRow {
  accountId: number;
  label: string | null;
  day: string;
  treasuryCash: string;
  observedAt: Date;
}

export async function getFirmCash(w: WhisperWindow): Promise<FirmCashRow[]> {
  const rows = await prisma.whisperFirmDay.findMany({
    where: { day: { gte: dayOf(w.start), lt: dayOf(w.end) } },
    orderBy: [{ day: "desc" }, { accountId: "asc" }],
  });
  return rows.map((r) => ({
    accountId: r.accountId,
    label: r.label,
    day: r.day,
    treasuryCash: S(money(r.treasuryCash.toString())),
    observedAt: r.observedAt,
  }));
}
