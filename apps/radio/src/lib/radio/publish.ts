import "@/lib/server-guard";
import { createHash } from "node:crypto";

import { getBucket } from "@gnomecorp/bucket";
import { prisma } from "@/lib/db";

import { MANIFEST_VERSION, type HourManifest, type ManifestItem, manifestKey } from "./manifest";
import { loadStation } from "./station";
import { addHours, hourKeyOf } from "./time";

/**
 * Rendering a compiled hour to its manifest and putting it in the bucket.
 *
 * Manifests are the only artifact a listener reads, and they are immutable once
 * published. Three rules keep that true.
 *
 * IDEMPOTENT BY CONTENT HASH. The publish job runs every 60 seconds against an hour
 * that mostly did not change. Re-PUTting an identical object would be harmless in the
 * bucket and expensive at the CDN, so an unchanged hour is compared and skipped.
 *
 * ONLY AN HOUR WHOSE VERSION EXCEEDS ITS PUBLISHED VERSION IS A CANDIDATE. That is
 * the cheap gate, taken before rendering anything.
 *
 * THE EPOCH MOVES ONLY WHEN A PUBLISHED HOUR CHANGED. Bumping it makes every held
 * client discard its manifest and refetch within one poll, which is exactly what a
 * mid-hour correction needs and exactly what publishing next Tuesday's 3am for the
 * first time does not.
 */

export interface PublishResult {
  hourKey: string;
  key: string;
  itemCount: number;
  published: boolean;
  epochBumped: boolean;
  reason: "published" | "republished" | "unchanged" | "up-to-date" | "empty";
}

/**
 * Hash of everything a client can hear or fetch.
 *
 * The presigned URLs are in it on purpose. Their expiry is snapped to UTC midnight,
 * so they are byte-identical for every listener all day and this hash is stable all
 * day; when the window does roll, the URL a held client is carrying has genuinely
 * gone stale and the epoch bump that follows is the correct behaviour rather than
 * churn.
 */
export function manifestContentHash(items: ManifestItem[]): string {
  return createHash("sha256").update(JSON.stringify(items)).digest("hex");
}

interface RenderedHour {
  items: ManifestItem[];
  version: number;
  needsVersionPublish: boolean;
}

async function renderHour(stationId: string, hourKey: string): Promise<RenderedHour> {
  const rows = await prisma.logItem.findMany({
    where: { stationId, hourKey, droppedAt: null },
    orderBy: { ordinal: "asc" },
    include: {
      track: { include: { artist: { select: { creditName: true } } } },
      talkover: { select: { id: true, airOpusKey: true, airAacKey: true } },
    },
  });

  const bucket = getBucket();
  const items: ManifestItem[] = [];
  let version = 0;
  let needsVersionPublish = false;

  for (const row of rows) {
    version = Math.max(version, row.version);
    if (row.publishedVersion === null || row.publishedVersion < row.version) needsVersionPublish = true;

    const item: ManifestItem = {
      seq: row.seq.toString(),
      ordinal: row.ordinal,
      startAt: row.startAt.toISOString(),
      durationMs: row.durationMs,
      kind: row.kind,
    };

    // Opus first. The wire contract carries one URL per item, so the AAC rendition is
    // only reached when a track has no Opus at all; a proper source list needs a
    // second field and a client that understands it.
    const key = row.track?.airOpusKey ?? row.track?.airAacKey ?? null;
    if (key) {
      item.url = await bucket.presignGet(key);
      item.trackId = row.track?.id;
      item.title = row.track?.title;
      const credit = row.track?.onAirCreditName || row.track?.artist?.creditName || "";
      if (credit) item.artist = credit;
    }

    if (row.spotUnitSeconds) {
      // Keyed off the slot rather than the item's kind, because a break read carries the
      // kind of whatever asset filled it (PROMO today) and dropping the slot length there
      // would hide the stopset from every downstream reader.
      item.spotUnitSeconds = row.spotUnitSeconds;
      // A slot with nothing behind it is the only thing a client has to resolve itself.
      // House reads are resolved at compile time, so this stays false for them and only
      // becomes true again if paid inventory ever needs a boundary-time auction.
      if (!key) item.fill = true;
    }

    const talkKey = row.talkover?.airOpusKey ?? row.talkover?.airAacKey ?? null;
    if (talkKey && row.talkoverStartMs !== null) {
      item.talkoverUrl = await bucket.presignGet(talkKey);
      item.talkoverStartMs = row.talkoverStartMs;
      if (row.duckToPct !== null) item.duckToPct = row.duckToPct;
    }

    items.push(item);
  }

  return { items, version, needsVersionPublish };
}

async function readPublishedHash(key: string): Promise<string | null> {
  const bucket = getBucket();
  try {
    if (!(await bucket.head(key))) return null;
    const bytes = await bucket.getBytes(key);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as HourManifest;
    if (!Array.isArray(parsed.items)) return null;
    return manifestContentHash(parsed.items);
  } catch (err) {
    // An unreadable existing object is treated as absent: republishing it is safe and
    // leaving a corrupt manifest in place is not.
    console.warn("[publish] could not read the published manifest", key, err);
    return null;
  }
}

export async function publishHour(opts: {
  stationId?: string;
  slug?: string;
  hourKey: string;
  now?: Date;
}): Promise<PublishResult> {
  const ctx = await loadStation({ id: opts.stationId, slug: opts.slug });
  const station = ctx.station;
  const hourKey = opts.hourKey;
  const key = manifestKey(station.slug, hourKey);
  const now = opts.now ?? new Date();

  const rendered = await renderHour(station.id, hourKey);
  if (!rendered.items.length) {
    return { hourKey, key, itemCount: 0, published: false, epochBumped: false, reason: "empty" };
  }

  const existingHash = await readPublishedHash(key);
  const hash = manifestContentHash(rendered.items);

  if (!rendered.needsVersionPublish && existingHash === hash) {
    return {
      hourKey,
      key,
      itemCount: rendered.items.length,
      published: false,
      epochBumped: false,
      reason: "up-to-date",
    };
  }

  // publishedVersion = version in one statement, because Prisma cannot set a column
  // from another column and a read-then-write loop would race the compiler.
  const stamp = async (): Promise<void> => {
    await prisma.$executeRaw`UPDATE "LogItem" SET "publishedVersion" = "version" WHERE "stationId" = ${station.id} AND "hourKey" = ${hourKey}`;
  };

  // The content is already in the bucket and only the bookkeeping is behind. Stamping
  // without a PUT keeps the next run cheap and leaves the epoch alone, because nothing
  // a client holds has changed.
  if (existingHash === hash) {
    await stamp();
    return {
      hourKey,
      key,
      itemCount: rendered.items.length,
      published: false,
      epochBumped: false,
      reason: "unchanged",
    };
  }

  // A first publish is invisible to every client: nobody is holding an hour that did
  // not exist. Overwriting one that did is the case the epoch exists for.
  //
  // The bump lands BEFORE the PUT so the object never carries an epoch older than the
  // station's. A client that refetches in the gap gets the previous manifest and its
  // previous epoch, notices the mismatch again, and refetches on the next poll. The
  // other order writes a manifest whose epoch is permanently one behind, which makes
  // every client refetch forever.
  const epochBumped = existingHash !== null;
  const epoch = epochBumped
    ? (await prisma.station.update({ where: { id: station.id }, data: { epoch: { increment: 1 } } })).epoch
    : station.epoch;

  const manifest: HourManifest = {
    v: MANIFEST_VERSION,
    stationSlug: station.slug,
    hourKey,
    epoch,
    version: rendered.version,
    publishedAt: now.toISOString(),
    items: rendered.items,
  };

  await getBucket().put(key, JSON.stringify(manifest), "application/json");
  await stamp();

  return {
    hourKey,
    key,
    itemCount: rendered.items.length,
    published: true,
    epochBumped,
    reason: epochBumped ? "republished" : "published",
  };
}

/**
 * Publish every hour from the current one out to the horizon.
 *
 * Current hour first: a correction to what is on air right now is worth more than
 * next Tuesday, and if the pass dies halfway the listener has the hour that matters.
 */
export async function publishPending(opts: {
  stationId?: string;
  slug?: string;
  now?: Date;
  hours?: number;
}): Promise<PublishResult[]> {
  const ctx = await loadStation({ id: opts.stationId, slug: opts.slug });
  const now = opts.now ?? new Date();
  const horizon = opts.hours ?? ctx.station.logHorizonHours;
  const first = hourKeyOf(now);

  const out: PublishResult[] = [];
  for (let i = 0; i < horizon; i++) {
    out.push(await publishHour({ stationId: ctx.station.id, hourKey: addHours(first, i), now }));
  }
  return out;
}
