import "@/lib/server-guard";

/**
 * Fire-and-forget Discord alert (low balance, campaign transitions, fraud
 * auto-pause, payout failures). No-op when ADS_DISCORD_WEBHOOK is unset, so the
 * core runs without it. Never throws into the worker loop, and the 5s timeout
 * means a hung webhook can never stall the (sequential) job scheduler.
 */
const FETCH_TIMEOUT_MS = 5_000;

export async function notify(content: string): Promise<void> {
  const url = process.env.ADS_DISCORD_WEBHOOK?.trim();
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: content.slice(0, 1900) }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    // best-effort
  }
}

/**
 * notify() with a per-key cooldown, for alerts expected to repeat while a condition
 * persists (an undeliverable campaign, a hot fraud signal, a quarantined posting):
 * the first send per key goes out, repeats within the cooldown are dropped.
 * In-memory and per-instance, so a worker restart re-sends at most one extra alert
 * per key; that is the right failure mode for a best-effort dedup.
 */
const DEFAULT_COOLDOWN_MS = 3_600_000;
const MAX_COOLDOWN_KEYS = 5_000;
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

/** GnomePay's own base URL, for clickable admin links in owner alerts. */
const APP_BASE = (process.env.AUTH_URL || "https://gnomepay.org").replace(/\/+$/, "");

/** Owner alert: a campaign just entered the review queue and needs approval. */
export async function notifyCampaignPending(name: string, site?: string): Promise<void> {
  await notify(`📋 Ad campaign needs review: **${name}**${site ? ` (site: ${site})` : ""} → ${APP_BASE}/admin/ads`);
}

/** Owner alert: a new publisher application is awaiting review + activation. */
export async function notifyPublisherPending(name: string, baseUrl: string): Promise<void> {
  await notify(`📋 New publisher application: **${name}** (${baseUrl}) → ${APP_BASE}/admin/ads/publishers`);
}

/** Owner alert: deposits this ingest run could not be attributed and were parked. */
export async function notifyUnmatchedDeposits(count: number): Promise<void> {
  await notify(
    `📥 ${count} deposit${count === 1 ? "" : "s"} could not be matched → ${APP_BASE}/admin/ads/deposits`,
  );
}

/** Owner alert: ingest quarantined an un-appliable posting (once per posting). */
export async function notifyIngestQuarantined(postingId: string, error: string): Promise<void> {
  await notifyOnce(
    `ingest-quarantine:${postingId}`,
    `⛔ Deposit ingest quarantined posting ${postingId}: ${error.slice(0, 200)} → ${APP_BASE}/admin/ops`,
    24 * 3_600_000,
  );
}
