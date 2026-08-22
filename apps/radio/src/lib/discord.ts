import "@/lib/server-guard";

/**
 * Fire-and-forget operator alerting. No-op when RADIO_DISCORD_WEBHOOK is unset, so a
 * fresh clone runs the worker with no secrets at all.
 *
 * Ported from apps/pay/src/lib/ads/discord.ts, including the two properties that
 * matter in a worker loop: it never throws into the caller, and the timeout means a
 * hung webhook cannot stall the scheduler behind it.
 */

const FETCH_TIMEOUT_MS = 5_000;
const MAX_CONTENT = 1900;

export async function notify(content: string): Promise<void> {
  const url = process.env.RADIO_DISCORD_WEBHOOK?.trim();
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: content.slice(0, MAX_CONTENT) }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    // Best effort. An alert that fails is not worth failing a job over.
  }
}

/**
 * notify() with a per-key cooldown.
 *
 * Every health condition here persists until someone fixes it: a short log horizon
 * stays short, a stalled render queue stays stalled. Without a cooldown the 5 minute
 * health job would post the same line 288 times a day and the channel would be
 * ignored by the second day.
 *
 * In memory and per instance, so a worker restart re-sends at most one extra alert
 * per key. That is the correct failure mode for a best-effort dedup: the alternative
 * is a database round trip on a path whose whole job is to work when things are
 * broken.
 */
const DEFAULT_COOLDOWN_MS = 3_600_000;
const MAX_COOLDOWN_KEYS = 2_000;
const lastSent = new Map<string, number>();

export async function notifyOnce(key: string, content: string, cooldownMs = DEFAULT_COOLDOWN_MS): Promise<void> {
  const now = Date.now();
  const last = lastSent.get(key);
  if (last !== undefined && now - last < cooldownMs) return;
  if (lastSent.size > MAX_COOLDOWN_KEYS) {
    const cutoff = now - 24 * 3_600_000;
    for (const [k, at] of lastSent) if (at < cutoff) lastSent.delete(k);
  }
  lastSent.set(key, now);
  await notify(content);
}

/** Test seam, and the reset a long-lived process would want after a config change. */
export function resetNotifyCooldowns(): void {
  lastSent.clear();
}
