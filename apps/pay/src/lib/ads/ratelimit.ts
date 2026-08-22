import "@/lib/server-guard";

/**
 * In-memory fixed-window velocity caps, keyed by (publisher, client ip):
 *  - the public impression beacon (30/min), so a forger can't loop the
 *    serve+beacon at machine speed;
 *  - decision minting on /ads/unit (120/min, generous: one page can hold several
 *    units), so a curl loop can't starve a small campaign's budget with 10-minute
 *    reservations; over the cap the route serves the unbilled house tile.
 * The fraud monitor, the 24h partner payout delay, and the confirm-time
 * budget/balance guard are the durable backstops. Per-instance and memory-only
 * (gnomepay-web is a single replica; a deploy resets it). Deliberately best-effort
 * and never a source of truth for money.
 */

const WINDOW_MS = 60_000;
const MAX_KEYS = 20_000;

interface Bucket {
  count: number;
  resetAt: number;
}

function makeLimiter(maxPerWindow: number): (key: string) => boolean {
  const buckets = new Map<string, Bucket>();
  return (key: string): boolean => {
    const now = Date.now();
    const b = buckets.get(key);
    if (!b || now >= b.resetAt) {
      if (buckets.size > MAX_KEYS) sweep(buckets, now);
      buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
      return true;
    }
    if (b.count >= maxPerWindow) return false;
    b.count += 1;
    return true;
  };
}

function sweep(buckets: Map<string, Bucket>, now: number): void {
  for (const [k, v] of buckets) if (now >= v.resetAt) buckets.delete(k);
}

const eventLimiter = makeLimiter(30);
const beaconIpLimiter = makeLimiter(60);
const unitLimiter = makeLimiter(120);

export function allowEvent(publisherId: string, ip: string | null): boolean {
  return eventLimiter(`${publisherId}:${ip ?? "noip"}`);
}

/** Ip-only pre-cap on the event beacon, applied BEFORE any DB work: a scraped
 *  (decisionId, token) replay loop costs at most this many decision reads a minute. */
export function allowBeaconIp(ip: string | null): boolean {
  return beaconIpLimiter(ip ?? "noip");
}

export function allowUnit(publisherId: string, ip: string | null): boolean {
  return unitLimiter(`${publisherId}:${ip ?? "noip"}`);
}
