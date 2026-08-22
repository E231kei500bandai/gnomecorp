import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";

/**
 * The shop registry mirror.
 *
 * Before this the only path to our own signs was a live 4-second blocking call on the
 * render path, so every load of the trade page made an outbound request, a GnomeStats
 * hiccup removed the section, and nothing was ever written down. There was no
 * yesterday: a price the owner changed on Tuesday was simply gone on Wednesday.
 *
 * `/shops?firmId=...&limit=100` is four requests and roughly three seconds against the
 * upstream rate budget, so a five-minute cadence costs about 3.3 percent of one
 * minute's allowance and the two-hour crawl stops bounding how fresh estate sign data
 * can be.
 *
 * TWO CLOCKS, kept apart everywhere. `observedAt` is when we read; `stockAt` is when
 * upstream's own record changed. The gap between them runs to hours, so collapsing
 * them would date every movement to a crawl rather than to the event.
 */

const DAY_MS = 86_400_000;

/** The widened shops projection. Every field below is served by GnomeStats today. */
export interface WhisperShopRow {
  shopId: string;
  world: string | null;
  x: number | null;
  y: number | null;
  z: number | null;
  ownerName: string | null;
  itemKey: string | null;
  itemName: string | null;
  material: string | null;
  buyPrice: string | null;
  sellPrice: string | null;
  batchQty: number | null;
  currentStock: number | null;
  active: boolean;
  offMarket: boolean;
  gamblingVenue: boolean;
  lastStockUpAt: string | null;
  lastStockDownAt: string | null;
  // Widened 2026-07-28. Absent on an older GnomeStats build, which is why every one is
  // read defensively rather than assumed.
  stockAt?: string | null;
  lastSeen?: string | null;
  firstSeenAt?: string | null;
  mirrorSeenAt?: string | null;
  adminShop?: boolean;
  itemCustom?: boolean;
  stackSize?: number | null;
  maxStockSeen?: number | null;
  lastRealDepthAt?: string | null;
  lastDrainedAt?: string | null;
  lastPriceChangeAt?: string | null;
  buySuppressed?: boolean;
  suppressReason?: string | null;
  passedOver?: boolean;
  passedOverSell?: boolean;
}

const dt = (s: string | null | undefined) => (s ? new Date(s) : null);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** One pull of the estate's signs, or a stated reason there are none. */
export async function fetchShopRows(): Promise<
  { state: "ok"; shops: WhisperShopRow[] } | { state: "skipped"; reason: string }
> {
  if (!env.whisperEnabled()) return { state: "skipped", reason: "whisper disabled" };
  const base = env.statsBaseUrl();
  const token = env.statsServiceToken();
  const owners = env.whisperShopOwnerUuids();
  const firms = env.whisperShopFirmIds();
  if (!base || !token) return { state: "skipped", reason: "stats not configured" };
  if (owners.length === 0 && firms.length === 0) return { state: "skipped", reason: "no owner or firm filter set" };

  const url = new URL(`${base.replace(/\/+$/, "")}/api/whisper/market`);
  if (owners.length) url.searchParams.set("owners", owners.join(","));
  if (firms.length) url.searchParams.set("firms", firms.join(","));

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  // A GnomeStats maintenance window answers 503. Treating it as a failure turns a
  // planned outage into a repeating failed job; it is a skip.
  if (res.status === 503) return { state: "skipped", reason: "GnomeStats is in shutdown" };
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`whisper sign sync failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as { shops?: WhisperShopRow[] };
  return { state: "ok", shops: data.shops ?? [] };
}

/**
 * Write today's posted ladder.
 *
 * One row per sign per UTC day, upserted, so a run inside the same day corrects that
 * day rather than appending a second observation. The day is OURS, derived from the
 * read clock, and deliberately not an upstream key: the market day string is
 * documented as opaque and a silent one-day misalignment would corrupt every
 * posted-versus-realized comparison.
 */
export async function whisperSignSync(): Promise<
  { shops: number; written: number; widened: boolean; missingStockAt: number } | { skipped: true; reason: string }
> {
  const pull = await fetchShopRows();
  if (pull.state === "skipped") return { skipped: true, reason: pull.reason };

  const now = new Date();
  const day = dayOf(now);
  let written = 0;
  let missingStockAt = 0;
  // Whether the upstream build actually serves the widened projection. Reported rather
  // than assumed, so a stats deploy that has not landed yet is visible as a fact on
  // the coverage page instead of as a column of nulls.
  const widened = pull.shops.some((s) => s.stockAt !== undefined || s.buySuppressed !== undefined);

  for (const s of pull.shops) {
    if (s.stockAt == null) missingStockAt++;
    const row = {
      itemKey: s.itemKey,
      itemName: s.itemName,
      material: s.material,
      ownerName: s.ownerName,
      world: s.world,
      x: s.x,
      y: s.y,
      z: s.z,
      buyPrice: s.buyPrice,
      sellPrice: s.sellPrice,
      batchQty: s.batchQty,
      currentStock: s.currentStock,
      stackSize: s.stackSize ?? null,
      maxStockSeen: s.maxStockSeen ?? null,
      active: s.active,
      offMarket: s.offMarket,
      adminShop: s.adminShop ?? false,
      itemCustom: s.itemCustom ?? false,
      buySuppressed: s.buySuppressed ?? false,
      suppressReason: s.suppressReason ?? null,
      passedOver: s.passedOver ?? false,
      passedOverSell: s.passedOverSell ?? false,
      lastPriceChangeAt: dt(s.lastPriceChangeAt),
      lastStockUpAt: dt(s.lastStockUpAt),
      lastStockDownAt: dt(s.lastStockDownAt),
      lastRealDepthAt: dt(s.lastRealDepthAt),
      lastDrainedAt: dt(s.lastDrainedAt),
      stockAt: dt(s.stockAt),
      observedAt: now,
    };
    await prisma.whisperSignDay.upsert({
      where: { shopId_day: { shopId: s.shopId, day } },
      create: { shopId: s.shopId, day, ...row },
      update: row,
    });
    written++;
  }

  // The sign feed is a coverage source for the item spine, so its as-of is stamped
  // here rather than inferred from a job timestamp.
  const keys = [...new Set(pull.shops.map((s) => s.itemKey).filter((k): k is string => !!k))];
  if (keys.length) {
    await prisma.whisperItem.updateMany({ where: { itemKey: { in: keys } }, data: { signSeenAt: now } });
  }

  return { shops: pull.shops.length, written, widened, missingStockAt };
}

/**
 * Rebuild the item spine.
 *
 * The TRADED set is always the left side. Building it from the market response instead
 * would make the coverage hole invisible by construction, because an item the market
 * feed does not know about would simply never appear.
 *
 * `variantKey` is material plus itemName and never the #code. The code is a per-server
 * sequential ChestShop id, so grouping on it splits Enchanted Book into twenty
 * variants across 2,655 rows; an item the market feed does not map keeps a null
 * variant and renders unmapped rather than being silently merged into a neighbour.
 */
export async function whisperItemSync(): Promise<{ items: number; mapped: number; unmapped: number }> {
  const traded = await prisma.$queryRaw<
    { itemKey: string; rows: number; firstTradedAt: Date; lastTradedAt: Date }[]
  >`
    SELECT "itemName" AS "itemKey",
           COUNT(*)::int AS rows,
           MIN("settledAt") AS "firstTradedAt",
           MAX("settledAt") AS "lastTradedAt"
    FROM "WhisperTxn"
    WHERE "itemName" IS NOT NULL AND "tradeKind" IS NOT NULL
    GROUP BY 1
  `;

  // Signs carry items we may never have traded, and a listed item with no fills is a
  // dead sign, which is one of the two things the board exists to show.
  const listed = await prisma.whisperSignDay.findMany({
    where: { itemKey: { not: null } },
    distinct: ["itemKey"],
    select: { itemKey: true, itemName: true, material: true, observedAt: true },
  });

  const market = await prisma.whisperMarketDay.findMany({
    distinct: ["itemKey"],
    orderBy: [{ itemKey: "asc" }, { day: "desc" }],
    select: { itemKey: true, syncedAt: true },
  });
  const marketAt = new Map(market.map((m) => [m.itemKey, m.syncedAt]));

  const byKey = new Map<
    string,
    {
      itemKey: string;
      material: string | null;
      itemName: string | null;
      rows: number;
      firstTradedAt: Date | null;
      lastTradedAt: Date | null;
      signSeenAt: Date | null;
    }
  >();

  for (const t of traded) {
    byKey.set(t.itemKey, {
      itemKey: t.itemKey,
      material: null,
      itemName: null,
      rows: t.rows,
      firstTradedAt: t.firstTradedAt,
      lastTradedAt: t.lastTradedAt,
      signSeenAt: null,
    });
  }
  for (const l of listed) {
    const key = l.itemKey!;
    const prev = byKey.get(key);
    byKey.set(key, {
      itemKey: key,
      material: l.material ?? prev?.material ?? null,
      itemName: l.itemName ?? prev?.itemName ?? null,
      rows: prev?.rows ?? 0,
      firstTradedAt: prev?.firstTradedAt ?? null,
      lastTradedAt: prev?.lastTradedAt ?? null,
      signSeenAt: l.observedAt,
    });
  }

  let mapped = 0;
  for (const v of byKey.values()) {
    // A variant needs both halves. One of them alone would collide across items.
    const variantKey = v.material && v.itemName ? `${v.material}|${v.itemName}` : null;
    if (variantKey) mapped++;
    const data = {
      material: v.material,
      itemName: v.itemName,
      variantKey,
      tradeRows: v.rows,
      firstTradedAt: v.firstTradedAt,
      lastTradedAt: v.lastTradedAt,
      marketSeenAt: marketAt.get(v.itemKey) ?? null,
      signSeenAt: v.signSeenAt,
    };
    await prisma.whisperItem.upsert({
      where: { itemKey: v.itemKey },
      create: { itemKey: v.itemKey, ...data },
      update: data,
    });
  }

  return { items: byKey.size, mapped, unmapped: byKey.size - mapped };
}

export { DAY_MS };

/**
 * Our signs as of the latest mirrored day, read from the database.
 *
 * This replaces a 4-second blocking outbound call on the render path. Every load of the
 * trade page used to make a live request, so a GnomeStats hiccup removed the section
 * entirely and nothing was ever written down: there was no yesterday to compare
 * against, and a price changed on Tuesday was simply gone on Wednesday.
 *
 * The mirror carries its own as-of, so a stalled worker renders as visibly old rows
 * rather than as an empty section that looks like owning no signs.
 */
export interface MirroredSigns {
  day: string | null;
  observedAt: Date | null;
  rows: {
    shopId: string;
    itemKey: string | null;
    itemName: string | null;
    ownerName: string | null;
    buyPrice: string | null;
    sellPrice: string | null;
    batchQty: number | null;
    currentStock: number | null;
    stockAt: Date | null;
    active: boolean;
    flags: string[];
  }[];
}

export async function getMirroredSigns(): Promise<MirroredSigns> {
  const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT MAX("day") AS day FROM "WhisperSignDay"
  `;
  const day = latest?.day ?? null;
  if (!day) return { day: null, observedAt: null, rows: [] };

  const rows = await prisma.whisperSignDay.findMany({
    where: { day },
    orderBy: [{ itemName: "asc" }, { shopId: "asc" }],
  });

  return {
    day,
    observedAt: rows.reduce<Date | null>((a, r) => (a === null || r.observedAt > a ? r.observedAt : a), null),
    rows: rows.map((r) => ({
      shopId: r.shopId,
      itemKey: r.itemKey,
      itemName: r.itemName,
      ownerName: r.ownerName,
      buyPrice: r.buyPrice?.toString() ?? null,
      sellPrice: r.sellPrice?.toString() ?? null,
      batchQty: r.batchQty,
      currentStock: r.currentStock,
      stockAt: r.stockAt,
      active: r.active,
      flags: [
        r.passedOver && "passed over",
        r.passedOverSell && "sell passed over",
        r.buySuppressed && (r.suppressReason ? `buy suppressed: ${r.suppressReason}` : "buy suppressed"),
        r.offMarket && "off market",
        !r.active && "inactive",
      ].filter((x): x is string => typeof x === "string"),
    })),
  };
}

// --- the competitive frame ------------------------------------------------------------

interface ContextResponse {
  items: { itemKey: string; competingShops: number; cheapestBuy: string | null; bestSell: string | null }[];
  exclusions?: { ownShops: number; applied: string[] };
}

/**
 * Ask upstream who else sells this, with OUR OWN signs excluded.
 *
 * The upstream item aggregates are computed over every shop including ours, so a
 * "cheapest seller" comparison against them is a tautology wherever we are the only
 * seller. The context route removes our shop ids before aggregating, and passing that
 * set is the entire point of the call.
 *
 * Our own posted prices are stored alongside, so rank is computed here from two figures
 * that were both observed rather than asserted by either side.
 */
export async function whisperCompetitorSync(): Promise<
  { items: number; written: number; uncontested: number } | { skipped: true; reason: string }
> {
  if (!env.whisperEnabled()) return { skipped: true, reason: "whisper disabled" };
  const base = env.statsBaseUrl();
  const token = env.statsServiceToken();
  if (!base || !token) return { skipped: true, reason: "stats not configured" };

  const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT MAX("day") AS day FROM "WhisperSignDay"
  `;
  if (!latest?.day) return { skipped: true, reason: "no sign day mirrored yet" };

  const signs = await prisma.whisperSignDay.findMany({
    where: { day: latest.day, itemKey: { not: null } },
    select: { shopId: true, itemKey: true, buyPrice: true, sellPrice: true },
  });
  if (signs.length === 0) return { skipped: true, reason: "no sign carries an item" };

  const ourShops = [...new Set(signs.map((s) => s.shopId))];
  const itemKeys = [...new Set(signs.map((s) => s.itemKey!))];

  const now = new Date();
  const day = dayOf(now);
  let written = 0;
  let uncontested = 0;

  const CHUNK = 200;
  for (let i = 0; i < itemKeys.length; i += CHUNK) {
    const chunk = itemKeys.slice(i, i + CHUNK);
    const url = new URL(`${base.replace(/\/+$/, "")}/api/whisper/market/context`);
    url.searchParams.set("items", chunk.join(","));
    url.searchParams.set("exclude", ourShops.join(","));

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    // A maintenance window answers 503. Treating it as a failure makes a planned
    // outage a repeating failed job; it is a skip.
    if (res.status === 503) return { skipped: true, reason: "GnomeStats is in shutdown" };
    // A build without the route answers 404. That is a stats deploy that has not landed
    // yet, and it is a skip rather than an error every two hours.
    if (res.status === 404) return { skipped: true, reason: "the context route is not deployed upstream yet" };
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`whisper competitor sync failed: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    const data = (await res.json()) as ContextResponse;

    for (const item of data.items ?? []) {
      const ours = signs.filter((s) => s.itemKey === item.itemKey);
      // A posted 0.00 buy is a DISABLED side upstream, not a free item, so it never
      // becomes our buy price.
      const ourBuy = ours
        .map((s) => (s.buyPrice && Number(s.buyPrice) > 0 ? Number(s.buyPrice) : null))
        .filter((v): v is number => v !== null)
        .sort((a, b) => a - b)[0];
      const ourSell = ours
        .map((s) => (s.sellPrice && Number(s.sellPrice) > 0 ? Number(s.sellPrice) : null))
        .filter((v): v is number => v !== null)
        .sort((a, b) => b - a)[0];

      if (item.competingShops === 0) uncontested++;

      const row = {
        competingShops: item.competingShops,
        cheapestBuy: item.cheapestBuy,
        bestSell: item.bestSell,
        ourBuy: ourBuy === undefined ? null : ourBuy.toFixed(2),
        ourSell: ourSell === undefined ? null : ourSell.toFixed(2),
        observedAt: now,
      };
      await prisma.whisperCompetitorDay.upsert({
        where: { itemKey_day: { itemKey: item.itemKey, day } },
        create: { itemKey: item.itemKey, day, ...row },
        update: row,
      });
      written++;
    }
  }

  return { items: itemKeys.length, written, uncontested };
}

export interface CompetitorRow {
  itemKey: string;
  competingShops: number;
  cheapestBuy: string | null;
  bestSell: string | null;
  ourBuy: string | null;
  ourSell: string | null;
  /** Where our buy price sits against the competing floor. Null where there is nothing
   *  to rank against, which is a different fact from being first. */
  buyRank: "cheapest" | "undercut" | "uncontested" | null;
  observedAt: Date;
}

export async function getCompetitors(): Promise<CompetitorRow[]> {
  const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT MAX("day") AS day FROM "WhisperCompetitorDay"
  `;
  if (!latest?.day) return [];
  const rows = await prisma.whisperCompetitorDay.findMany({
    where: { day: latest.day },
    orderBy: { competingShops: "desc" },
  });
  return rows.map((r) => {
    const ourBuy = r.ourBuy === null ? null : Number(r.ourBuy);
    const cheapest = r.cheapestBuy === null ? null : Number(r.cheapestBuy);
    return {
      itemKey: r.itemKey,
      competingShops: r.competingShops,
      cheapestBuy: r.cheapestBuy?.toString() ?? null,
      bestSell: r.bestSell?.toString() ?? null,
      ourBuy: r.ourBuy?.toString() ?? null,
      ourSell: r.ourSell?.toString() ?? null,
      // Uncontested is stated as itself. Calling it cheapest would be true and useless:
      // there is nobody to be cheaper than.
      buyRank:
        ourBuy === null
          ? null
          : r.competingShops === 0
            ? "uncontested"
            : cheapest === null
              ? null
              : ourBuy <= cheapest
                ? "cheapest"
                : "undercut",
      observedAt: r.observedAt,
    };
  });
}

// --- sign events and listing eras --------------------------------------------------------

/**
 * Mirror the per-sign change history and the selling eras.
 *
 * Keyset-paged on the upstream cursor, so a growing table cannot skip or duplicate rows
 * between pages the way an offset walk would. The resume point is the newest row we
 * already hold: the upstream table is append-only and ordered on the same key, so
 * nothing older can arrive later.
 */
export async function whisperSignHistorySync(): Promise<
  | {
      events: number;
      listings: number;
      pages: number;
      /** How many signs were asked about. */
      shopsAsked: number;
      /**
       * True when the first page was empty AND we resumed from a cursor, which is the
       * CAUGHT-UP state and the normal steady state for this job.
       *
       * The field this replaces reported a bare `emptyFirstPage`, which is true both
       * when there is nothing new and when there is nothing at all. Those are opposite
       * facts, and reporting them identically made a healthy run carrying 3,651
       * mirrored events read as a feed with no data.
       */
      caughtUp: boolean;
      /** True when a COLD start returned nothing, which is the real empty case. */
      coldAndEmpty: boolean;
    }
  | { skipped: true; reason: string }
> {
  if (!env.whisperEnabled()) return { skipped: true, reason: "whisper disabled" };
  const base = env.statsBaseUrl();
  const token = env.statsServiceToken();
  if (!base || !token) return { skipped: true, reason: "stats not configured" };

  const [latest] = await prisma.$queryRaw<{ day: string | null }[]>`
    SELECT MAX("day") AS day FROM "WhisperSignDay"
  `;
  if (!latest?.day) return { skipped: true, reason: "no sign day mirrored yet" };
  const shops = (
    await prisma.whisperSignDay.findMany({ where: { day: latest.day }, select: { shopId: true }, distinct: ["shopId"] })
  ).map((s) => s.shopId);
  if (shops.length === 0) return { skipped: true, reason: "no signs" };

  const newest = await prisma.whisperSignEvent.findFirst({ orderBy: [{ capturedAt: "desc" }, { id: "desc" }] });
  let cursor = newest ? `${newest.capturedAt.toISOString()}|${newest.id}` : null;

  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  let events = 0;
  let pages = 0;
  let firstPageRows = -1;

  for (let guard = 0; guard < 40; guard++) {
    const url = new URL(`${base.replace(/\/+$/, "")}/api/whisper/shops/history`);
    url.searchParams.set("shops", shops.join(","));
    url.searchParams.set("limit", "2000");
    if (cursor) url.searchParams.set("since", cursor);

    const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(30_000) });
    if (res.status === 503) return { skipped: true, reason: "GnomeStats is in shutdown" };
    if (res.status === 404) return { skipped: true, reason: "the history route is not deployed upstream yet" };
    if (!res.ok) throw new Error(`whisper sign history failed: HTTP ${res.status}`);

    const data = (await res.json()) as {
      rows: {
        id: string;
        shopId: string;
        capturedAt: string;
        buyPrice: string | null;
        sellPrice: string | null;
        currentStock: number | null;
        active: boolean;
        changeKind: string;
        listingId: string | null;
      }[];
      nextCursor: string | null;
    };
    pages++;
    if (firstPageRows < 0) firstPageRows = data.rows.length;

    if (data.rows.length > 0) {
      const created = await prisma.whisperSignEvent.createMany({
        data: data.rows.map((r) => ({
          id: r.id,
          shopId: r.shopId,
          capturedAt: new Date(r.capturedAt),
          buyPrice: r.buyPrice,
          sellPrice: r.sellPrice,
          currentStock: r.currentStock,
          active: r.active,
          changeKind: r.changeKind,
          listingId: r.listingId,
        })),
        skipDuplicates: true,
      });
      events += created.count;
    }

    cursor = data.nextCursor;
    if (!cursor) break;
  }

  // Listing eras are rewritten wholesale rather than appended: a closed era gains its
  // closedAt and closeReason after the fact, so an append-only mirror would freeze
  // every listing open.
  const lres = await fetch(`${base.replace(/\/+$/, "")}/api/whisper/listings?shops=${shops.join(",")}`, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  let listings = 0;
  if (lres.ok) {
    const ldata = (await lres.json()) as {
      listings: {
        id: string;
        shopId: string;
        itemKey: string | null;
        material: string | null;
        itemName: string | null;
        openedAt: string;
        closedAt: string | null;
        closeReason: string | null;
        origin: string | null;
      }[];
    };
    for (const l of ldata.listings ?? []) {
      const row = {
        shopId: l.shopId,
        itemKey: l.itemKey,
        material: l.material,
        itemName: l.itemName,
        openedAt: new Date(l.openedAt),
        closedAt: l.closedAt ? new Date(l.closedAt) : null,
        closeReason: l.closeReason,
        origin: l.origin,
      };
      await prisma.whisperListing.upsert({ where: { id: l.id }, create: { id: l.id, ...row }, update: row });
      listings++;
    }
  }

  const resumed = newest !== null;
  return {
    events,
    listings,
    pages,
    shopsAsked: shops.length,
    caughtUp: resumed && firstPageRows === 0,
    coldAndEmpty: !resumed && firstPageRows === 0,
  };
}
