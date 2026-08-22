import "@/lib/server-guard";
import { env } from "@/lib/env";

/**
 * The listener counter.
 *
 * It lives in process memory and nowhere else. A radio listener is a browser that
 * polled /api/now inside the last couple of intervals, which is a fact with a
 * lifetime of two minutes; writing it to Postgres would put a row-per-listener-poll
 * write on the one route that has to stay cheap, and the answer would be no better.
 * The worker samples this into ListenerSample for the numbers that need history.
 *
 * It undercounts across replicas. One web service is the shipped topology, and a
 * second replica would report two independent counts rather than one wrong one, so
 * the failure is legible. If radio ever scales out, this becomes a Redis set and
 * nothing else changes.
 *
 * Ids come from the client and are opaque to us: a random string held in
 * sessionStorage, not a cookie and not an identity. Nothing here is written down.
 */

/** A listener is counted for this many polls after their last one. Two and a half
 *  covers one dropped poll without inflating the count on a closed tab. */
const TTL_POLLS = 2.5;

const seen = new Map<string, number>();
let lastPrune = 0;

function ttlMs(): number {
  return env.pollSeconds() * TTL_POLLS * 1000;
}

/** Amortised: the map is only walked when a poll interval has elapsed since the
 *  last walk, so a burst of polls at an item boundary does not walk it 200 times. */
function prune(now: number): void {
  if (now - lastPrune < env.pollSeconds() * 1000) return;
  lastPrune = now;
  const cutoff = now - ttlMs();
  for (const [id, at] of seen) {
    if (at < cutoff) seen.delete(id);
  }
}

export function listenerCount(now: number = Date.now()): number {
  prune(now);
  return countActive(now);
}

/**
 * Record a poll and answer whether this listener has a slot.
 *
 * An existing listener always keeps theirs. The cap sheds arrivals, never the
 * audience already tuned in, because dropping someone mid-song to make room for a
 * stranger is the worse of the two failures. A refused client runs its local
 * evergreen loop and keeps retrying.
 */
export function admit(clientId: string, now: number = Date.now()): boolean {
  prune(now);
  const known = seen.has(clientId);
  if (!known && countActive(now) >= env.maxConcurrentListeners()) return false;
  seen.set(clientId, now);
  return true;
}

function countActive(now: number): number {
  const cutoff = now - ttlMs();
  let n = 0;
  for (const at of seen.values()) if (at >= cutoff) n++;
  return n;
}

/** Test seam, and the worker's reset after a sample is written. */
export function resetListeners(): void {
  seen.clear();
  lastPrune = 0;
}
