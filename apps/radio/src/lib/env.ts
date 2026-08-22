import "@/lib/server-guard";

/**
 * Server-only environment access, written as accessor CLOSURES rather than a
 * validated object (same shape as apps/pay/src/lib/env.ts). Nothing is read at
 * import time, so a missing variable throws at the first USE and takes out only
 * the one feature that needs it. A boot-time schema check would instead refuse to
 * start the web service, which on a station means dead air over a typo in a
 * variable no listener path touches.
 *
 * The local instance runs with NO secrets: every accessor a first-run developer
 * hits has a default, and the two that cannot (Discord OAuth) are gated behind
 * discordConfigured().
 */

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

function optional(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v : fallback;
}

/** Bounded numeric read. An out-of-range or unparseable value falls back rather
 *  than propagating a NaN into a poll interval or a listener cap. */
function bounded(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

function uuidList(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export const env = {
  databaseUrl: () => required("DATABASE_URL"),

  /** Origin the station serves from. Used to build absolute URLs off-request. */
  publicBaseUrl: () => optional("RADIO_PUBLIC_BASE_URL", "http://localhost:3000"),

  /** The single station this deployment runs. Everything is keyed by station id,
   *  so a second station later is data rather than code. */
  stationSlug: () => optional("RADIO_STATION_SLUG", "gnomeradio"),

  /**
   * Discord OAuth is the estate-wide identity, but it is OPTIONAL here: a fresh
   * clone has no client id and must still run. Unset means the provider is not
   * registered at all rather than registered and broken.
   */
  discordConfigured: () =>
    Boolean(process.env.AUTH_DISCORD_ID?.trim() && process.env.AUTH_DISCORD_SECRET?.trim()),

  /**
   * Local operator sign-in with no secrets and no OAuth round trip.
   *
   * The NODE_ENV half of this guard is not decoration. `next build` and `next start`
   * both set NODE_ENV=production, as does every Railway service, so leaving
   * RADIO_DEV_AUTH=1 on a prod service cannot open a passwordless SUPER_ADMIN door.
   * Both halves must hold.
   */
  devAuthEnabled: () => process.env.NODE_ENV !== "production" && process.env.RADIO_DEV_AUTH === "1",

  /** Minecraft UUIDs rooted as SUPER_ADMIN. Sole source of the owner role: the
   *  in-app access screen can never grant or revoke it. Set on web AND worker. */
  superAdminMcUuids: () => uuidList("SUPER_ADMIN_MC_UUIDS"),
  /** Minecraft UUIDs auto-granted ADMIN at Minecraft link time. */
  adminMcUuids: () => uuidList("ADMIN_MC_UUIDS"),
  /** Minecraft UUIDs auto-granted PRODUCER (the second voice). */
  producerMcUuids: () => uuidList("PRODUCER_MC_UUIDS"),

  // --- Listener control plane ---
  // The poll is the only metered path that grows with the audience, so its interval
  // is tunable without a deploy. The cost ceiling depends on that being true.

  /** Seconds between /api/now polls, before the client's random phase offset. */
  pollSeconds: () => bounded("RADIO_POLL_SECONDS", 60, 10, 600),
  /** How early the client arms the next item. */
  preloadLeadSeconds: () => bounded("RADIO_PRELOAD_LEAD_SECONDS", 20, 5, 120),
  /** Random spread on top of the lead. Without it every listener requests the same
   *  object in the same instant, which the deterministic clock guarantees. */
  preloadJitterSeconds: () => bounded("RADIO_PRELOAD_JITTER_SECONDS", 15, 0, 120),
  /** Past this, /api/now sheds load and clients run their local evergreen loop. */
  maxConcurrentListeners: () => bounded("RADIO_MAX_LISTENERS", 500, 1, 100_000),
};
