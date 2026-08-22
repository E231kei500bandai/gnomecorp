import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { dcapi } from "@/lib/dcapi/client";
import { money, toMoneyString, type Money } from "@/lib/money";
import { classifyTxn, ESTATE_INTERNAL_NAMES } from "./classify";

/**
 * GnomeWhisper sync jobs: read-only pulls from the Treasury feeds, the money
 * sites' analytics routes and the GnomeStats market route into the local
 * Whisper* mirror tables. Every job no-ops while WHISPER_ENABLED is off.
 * Nothing here moves money.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const FEED_PAGE_LIMIT = 200;
const MAX_FEED_PAGES_PER_RUN = 20; // backfill continues next run via the cursor
const SITE_BACKFILL_DAYS = 90;
const SITE_RESYNC_DAYS = 3; // re-pull recent days (today's rows keep growing)
const MARKET_WINDOW_DAYS = 90;

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// --- Treasury feed sync -------------------------------------------------------

export async function whisperTreasurySync(): Promise<{ accounts: number; rows: number } | { skipped: true }> {
  if (!env.whisperEnabled()) return { skipped: true };
  const registry = env.whisperAccounts();
  if (registry.length === 0) return { skipped: true };

  // Governed list only. Feeding the account labels in made the label "Personal"
  // match the memo "Personal balance tax" and delete 42 tax charges from the P&L.
  const internalNames = ESTATE_INTERNAL_NAMES;
  let rows = 0;

  for (const acct of registry) {
    const account = await prisma.whisperAccount.upsert({
      where: { accountId: acct.accountId },
      create: { label: acct.label, accountId: acct.accountId, kind: acct.kind },
      update: { label: acct.label, kind: acct.kind },
    });

    let since = Number(account.lastTxnId);
    let drained = false; // the feed reported no more pages, so our mirror is caught up
    for (let page = 0; page < MAX_FEED_PAGES_PER_RUN; page++) {
      const { data } = await dcapi.getAccountFeed(acct.accountId, since, FEED_PAGE_LIMIT, acct.token);
      if (data.items.length > 0) {
        const created = await prisma.whisperTxn.createMany({
          data: data.items.map((item) => {
            const c = classifyTxn(item, internalNames);
            return {
              accountId: acct.accountId,
              postingId: BigInt(item.postingId),
              txnId: BigInt(item.txnId),
              amount: toMoneyString(money(item.amount)),
              memo: item.memo ?? item.message,
              settledAt: new Date(item.settledAt),
              initiatorUuid: item.initiatorUuid,
              pluginSystem: item.pluginSystem,
              class: c.class,
              tradeKind: c.tradeKind,
              counterparty: c.counterparty,
              counterpartyUuid: c.counterpartyUuid,
              itemName: c.itemName,
              qty: c.qty,
              unitPrice: c.unitPrice,
            };
          }),
          skipDuplicates: true,
        });
        rows += created.count;
      }
      const advanced = data.nextCursor !== null && data.nextCursor > since ? data.nextCursor : null;
      if (advanced !== null) {
        since = advanced;
        await prisma.whisperAccount.update({
          where: { accountId: acct.accountId },
          data: { lastTxnId: BigInt(since) },
        });
      }
      if (!data.hasMore || advanced === null) {
        drained = !data.hasMore;
        break;
      }
    }

    // Balances are public reads; best-effort refresh.
    try {
      const { data: bal } = await dcapi.getBalance(acct.accountId);
      const observedAt = new Date();
      const observed = money(bal.balance);
      await prisma.whisperAccount.update({
        where: { accountId: acct.accountId },
        data: { cachedBalance: toMoneyString(observed), balanceAt: observedAt },
      });
      // Snapshot from the value we just read, never from a later re-read of
      // cachedBalance: the catch below deliberately retains the stale figure, so a
      // re-read on a failed refresh would record yesterday's balance as today's
      // observation and manufacture drift.
      await captureAccountDay(acct.accountId, observed, observedAt, drained);
    } catch {
      // Keep the stale cached balance, and record the day as derived-only so the
      // spine stays dense through an outage instead of gaining a hole.
      await captureAccountDay(acct.accountId, null, null, false).catch(() => {});
    }
  }
  return { accounts: registry.length, rows };
}

/**
 * Write today's closing balance for one account.
 *
 * derivedClose is always our own sum. observedClose is the independent DCAPI read,
 * and is only recorded when the feed drained in this run: mid-backfill the mirror
 * is knowingly behind, so the difference would measure our own paging rather than a
 * missing posting.
 *
 * Even when drained the two reads are not simultaneous (the balance is fetched after
 * the last feed page), so a posting landing in between shows as drift that is really
 * a race. The watermark records what our sum covered, and a single non-zero drift is
 * therefore never treated as a finding: the surface requires two consecutive
 * observations to disagree.
 */
async function captureAccountDay(
  accountId: number,
  observed: Money | null,
  observedAt: Date | null,
  drained: boolean,
): Promise<void> {
  const day = utcDay(new Date());
  const agg = await prisma.whisperTxn.aggregate({
    where: { accountId },
    _sum: { amount: true },
    _max: { postingId: true },
  });
  const derived = money((agg._sum.amount ?? 0).toString());
  const watermark = agg._max.postingId ?? null;

  const record = observed !== null && drained;
  const data = {
    derivedClose: toMoneyString(derived),
    observedClose: record ? toMoneyString(observed) : null,
    observedAt: record ? observedAt : null,
    watermarkPostingId: watermark,
    drift: record ? toMoneyString(observed.minus(derived)) : null,
    source: record ? "OBSERVED" : "DERIVED",
  };

  await prisma.whisperAccountDay.upsert({
    where: { accountId_day: { accountId, day } },
    create: { accountId, day, ...data },
    update: data,
  });
}

// --- Site analytics sync (fundme + stack via their service routes) -------------

interface SiteAnalyticsDay {
  day: string;
  flows: { txnType: string; acctType: string; in: string; out: string }[];
  kinds: { kind: string; in: string; out: string; count: number }[];
  products: { line: string; gross: string; fee: string; net: string; count: number; payers: number }[];
  counterparties: { uuid: string; name: string | null; in: string; out: string; count: number }[];
}

interface SiteAnalyticsPayload {
  site: string;
  from: string;
  to: string;
  balancesByType: Record<string, string>;
  inFlight: string;
  days: SiteAnalyticsDay[];
}

async function fetchSiteAnalytics(site: "FUNDME" | "STACK", from: string, to: string): Promise<SiteAnalyticsPayload | null> {
  const cfg = env.siteConfig(site);
  if (!cfg) return null;
  const url = new URL(`${cfg.baseUrl.replace(/\/+$/, "")}/api/gnomepay/analytics`);
  url.searchParams.set("from", from);
  url.searchParams.set("to", to);
  // One retry after a pause: the Railway edge can briefly 404 a live domain with
  // "Application not found" before the request ever reaches the site, and one such
  // blip (2026-07-30) cost the whole hourly run. A genuine failure pays one spare
  // request and ten seconds, then surfaces as before.
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${cfg.serviceToken}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`whisper site analytics ${site} failed: HTTP ${res.status} ${body.slice(0, 200)}`);
      }
      return (await res.json()) as SiteAnalyticsPayload;
    } catch (err) {
      if (attempt >= 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

/** A site's own revenue for a day: fee income plus firm revenue (system deposits
 *  crediting OPERATING). Derived from the generic flow rows so the sites do not
 *  hardcode a revenue notion. */
function dayRevenue(day: SiteAnalyticsDay): string {
  let total = money(0);
  for (const f of day.flows) {
    if (f.acctType === "FEE") total = total.plus(money(f.in));
    if (f.acctType === "OPERATING" && f.txnType === "DEPOSIT") total = total.plus(money(f.in));
  }
  return toMoneyString(total);
}

/** Pull one site's analytics window and upsert its day rows. Returns the day count,
 *  or null when the site is not wired. */
async function syncSiteDays(site: "FUNDME" | "STACK"): Promise<number | null> {
  const latest = await prisma.whisperSiteDay.findFirst({
    where: { site },
    orderBy: { day: "desc" },
    select: { day: true },
  });
  const now = Date.now();
  const fromMs = latest
    ? Date.parse(`${latest.day}T00:00:00Z`) - SITE_RESYNC_DAYS * DAY_MS
    : now - SITE_BACKFILL_DAYS * DAY_MS;
  const payload = await fetchSiteAnalytics(site, utcDay(new Date(fromMs)), utcDay(new Date(now)));
  if (!payload) return null; // site not wired: skip (fail-open, same as export)

  // balancesByType and inFlight are a LIVE snapshot of the site right now, not a
  // per-day position. Writing them onto every day in the re-request window stamped
  // one instant across up to SITE_RESYNC_DAYS of history, so a day row asserted a
  // balance nobody measured that day (prod carried 16 distinct blobs across 52
  // FUNDME rows). They now land only on the current day, with the observation time.
  const today = utcDay(new Date(now));
  const observedAt = new Date();

  let days = 0;
  for (const d of payload.days) {
    const live = d.day === today;
    const flow = {
      flows: d.flows,
      revenue: dayRevenue(d),
      payers: d.products.reduce((a, p) => a + p.payers, 0),
      detail: { kinds: d.kinds, products: d.products, counterparties: d.counterparties },
    };
    const snapshot = live
      ? { balancesByType: payload.balancesByType, inFlight: payload.inFlight, balanceAt: observedAt }
      : {};

    await prisma.whisperSiteDay.upsert({
      where: { site_day: { site, day: d.day } },
      // A historical row still needs the non-null columns filled on create; it gets
      // an empty snapshot rather than a borrowed one.
      create: { site, day: d.day, balancesByType: {}, inFlight: "0", ...flow, ...snapshot },
      update: { ...flow, ...snapshot },
    });
    days++;
  }
  return days;
}

export async function whisperSiteSync(): Promise<{ sites: number; days: number } | { skipped: true }> {
  if (!env.whisperEnabled()) return { skipped: true };
  let sites = 0;
  let days = 0;
  const failures: string[] = [];

  // The sites are independent pulls, so one site's outage must not cost the other
  // its sync (the 2026-07-30 FUNDME blip also skipped STACK for the hour). Any
  // failure still fails the job at the end, so JobRun records the gap.
  for (const site of ["FUNDME", "STACK"] as const) {
    try {
      const synced = await syncSiteDays(site);
      if (synced === null) continue;
      sites++;
      days += synced;
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (failures.length > 0) throw new Error(failures.join("; "));
  return { sites, days };
}

// --- GnomeStats market context sync --------------------------------------------

interface MarketItem {
  itemKey: string;
  minBuyPrice: string | null;
  maxSellPrice: string | null;
  history: { day: string; sales: string; totalQuantity: string; totalVolume: string; avgUnitPrice: string }[];
}

export async function whisperMarketSync(): Promise<
  { items: number; days: number; requested: number; covered: number; missing: number } | { skipped: true }
> {
  if (!env.whisperEnabled()) return { skipped: true };
  const base = env.statsBaseUrl();
  const token = env.statsServiceToken();
  if (!base || !token) return { skipped: true };

  const since = new Date(Date.now() - MARKET_WINDOW_DAYS * DAY_MS);
  // Ranked by traded gross, then chunked. The previous implementation took an
  // UNORDERED groupBy and sliced the first 100 against the route's MAX_ITEMS, while
  // prod holds 351 traded names: 141 items had no market row at all, 81 were over a
  // week stale, and WHICH 100 refreshed was nondeterministic run to run. Ranking
  // makes the partial case deterministic, and chunking removes it entirely.
  const traded = await prisma.whisperTxn.groupBy({
    by: ["itemName"],
    where: { class: { in: ["TRADE_SALE", "TRADE_BUY"] }, itemName: { not: null }, settledAt: { gte: since } },
    _sum: { amount: true },
  });
  const itemKeys = traded
    .filter((t): t is typeof t & { itemName: string } => !!t.itemName)
    .sort((a, b) => Math.abs(Number(b._sum.amount ?? 0)) - Math.abs(Number(a._sum.amount ?? 0)))
    .map((t) => t.itemName);
  if (itemKeys.length === 0) return { items: 0, days: 0, requested: 0, covered: 0, missing: 0 };

  const CHUNK = 100; // the route's MAX_ITEMS, per request rather than in total
  const chunks: string[][] = [];
  for (let i = 0; i < itemKeys.length; i += CHUNK) chunks.push(itemKeys.slice(i, i + CHUNK));

  const items: MarketItem[] = [];
  for (const chunk of chunks) {
    const url = new URL(`${base.replace(/\/+$/, "")}/api/whisper/market`);
    url.searchParams.set("items", chunk.join(","));
    url.searchParams.set("days", String(MARKET_WINDOW_DAYS));
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      // A GnomeStats maintenance window answers 503. Treating it as a failure made
      // a planned outage a repeating failed job; it is a skip.
      if (res.status === 503) return { skipped: true };
      const body = await res.text().catch(() => "");
      throw new Error(`whisper market sync failed: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    const data = (await res.json()) as { items: MarketItem[] };
    items.push(...data.items);
  }

  let days = 0;
  for (const item of items) {
    const lastDay = item.history.length > 0 ? item.history[item.history.length - 1].day : null;
    for (const h of item.history) {
      const isLatest = h.day === lastDay;
      // minBuyPrice and maxSellPrice are a CURRENT registry snapshot, not an as-of
      // figure, so they attach to the newest day only. On every other day the update
      // must omit them rather than write null: writing null erased whatever the
      // previous run had recorded, which is why only 186 of 6,045 rows carried a
      // bestBuy. Stamping today's floor across history would be worse still, since
      // it asserts a price nobody measured on those days.
      const best = isLatest ? { bestBuy: item.minBuyPrice, bestSell: item.maxSellPrice } : {};
      await prisma.whisperMarketDay.upsert({
        where: { itemKey_day: { itemKey: item.itemKey, day: h.day } },
        create: {
          itemKey: item.itemKey,
          day: h.day,
          avgUnitPrice: h.avgUnitPrice,
          totalQuantity: BigInt(h.totalQuantity),
          totalVolume: h.totalVolume,
          sales: BigInt(h.sales),
          ...best,
        },
        update: {
          avgUnitPrice: h.avgUnitPrice,
          totalQuantity: BigInt(h.totalQuantity),
          totalVolume: h.totalVolume,
          sales: BigInt(h.sales),
          ...best,
        },
      });
      days++;
    }
  }
  const covered = new Set(items.map((i) => i.itemKey));
  return {
    items: items.length,
    days,
    requested: itemKeys.length,
    covered: covered.size,
    missing: itemKeys.filter((k) => !covered.has(k)).length,
  };
}
