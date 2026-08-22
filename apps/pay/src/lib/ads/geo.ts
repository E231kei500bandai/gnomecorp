import "@/lib/server-guard";
import { env } from "@/lib/env";
import { isValidTimeZone } from "./daypart";

/**
 * Geo resolution for targeting. COUNTRY is always server-derived from the
 * connection IP (never client-declared) because it gates billing. TIMEZONE
 * prefers the viewer's client cookie but cross-checks it against the IP-derived
 * timezone: if the two disagree by more than an hour, we distrust the cookie and
 * fall back to the geo timezone, flagging the mismatch.
 *
 * MaxMind GeoLite2-City is loaded lazily only when MAXMIND_DB_PATH is set and the
 * optional `maxmind` package is installed; otherwise geo degrades to "unknown"
 * (targeted campaigns are then simply ineligible). The core runs without it;
 * serving-platform integration provides the DB.
 *
 * PRIVACY COUPLING: the shipped Privacy Policy (src/lib/legal-content.ts,
 * PRIVACY section 3) states that production runs no geolocation and records
 * not even a country. Setting MAXMIND_DB_PATH in production makes that claim
 * false (decide.ts persists country onto AdDecision and the permanent
 * AdStatDay rollups). Rewrite section 3 and bump LEGAL_VERSION before wiring
 * geo in prod.
 */

export interface GeoResult {
  country: string | null; // ISO alpha-2, uppercase
  timezone: string | null; // IANA
  tzMismatch: boolean; // cookie tz distrusted in favor of geo tz
}

interface MmReader {
  get(ip: string): { country?: { iso_code?: string }; location?: { time_zone?: string } } | null;
}

let readerPromise: Promise<MmReader | null> | null = null;

async function getReader(): Promise<MmReader | null> {
  const dbPath = env.maxmindDbPath();
  if (!dbPath) return null;
  if (!readerPromise) {
    readerPromise = (async () => {
      try {
        // Optional dependency, resolved at runtime only where geo is wired. The
        // env-derived specifier keeps both tsc and the bundler from requiring it
        // at build time (defaults to "maxmind").
        const pkg = process.env.ADS_GEO_PACKAGE || "maxmind";
        const maxmind = (await import(pkg)) as { open: (p: string) => Promise<MmReader> };
        return await maxmind.open(dbPath);
      } catch {
        return null;
      }
    })();
  }
  return readerPromise;
}

/** UTC offset (minutes) of a timezone at an instant, or null if tz invalid. */
export function tzOffsetMinutes(tz: string, at: Date): number | null {
  if (!isValidTimeZone(tz)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const m: Record<string, number> = {};
  for (const p of parts) if (p.type !== "literal") m[p.type] = Number(p.value);
  if ([m.year, m.month, m.day, m.hour, m.minute, m.second].some((n) => Number.isNaN(n))) return null;
  const asUtc = Date.UTC(m.year, m.month - 1, m.day, m.hour % 24, m.minute, m.second);
  return Math.round((asUtc - at.getTime()) / 60000);
}

export async function resolveGeo(
  ip: string | null,
  cookieTz: string | null,
  now: Date,
): Promise<GeoResult> {
  let country: string | null = null;
  let geoTz: string | null = null;

  if (ip) {
    const reader = await getReader();
    const rec = reader?.get(ip) ?? null;
    country = rec?.country?.iso_code?.toUpperCase() ?? null;
    geoTz = rec?.location?.time_zone ?? null;
  }

  const cookieValid = !!cookieTz && isValidTimeZone(cookieTz);
  let timezone: string | null = null;
  let tzMismatch = false;

  if (cookieValid && geoTz) {
    const a = tzOffsetMinutes(cookieTz!, now);
    const b = tzOffsetMinutes(geoTz, now);
    if (a !== null && b !== null && Math.abs(a - b) > 60) {
      timezone = geoTz; // distrust the cookie
      tzMismatch = true;
    } else {
      timezone = cookieTz;
    }
  } else if (cookieValid) {
    timezone = cookieTz; // no geo tz to cross-check against
  } else {
    timezone = geoTz;
  }

  return { country, timezone, tzMismatch };
}
