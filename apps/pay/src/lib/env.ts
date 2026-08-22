import "@/lib/server-guard";

/**
 * Server-only typed environment access. Importing this from a client component
 * fails the build (via the server guard) - the DCAPI token and service secrets
 * must never reach the browser.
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

export type SiteKey = "FUNDME" | "STACK";

export const ALL_SITES: readonly SiteKey[] = ["FUNDME", "STACK"] as const;

export interface SiteConfig {
  baseUrl: string;
  serviceToken: string;
}

export const env = {
  databaseUrl: () => required("DATABASE_URL"),

  // DCAPI / Treasury - GnomePay's own firm 2231 BUSINESS token (read-side use).
  dcapiBaseUrl: () => optional("DCAPI_BASE_URL", "https://api.democracycraft.net/economy"),
  dcapiBusinessToken: () => required("DCAPI_BUSINESS_TOKEN"),

  // GnomePay firm identity (firm 2231, custodial account 108394).
  firmName: () => optional("FIRM_NAME", "GnomePay"),
  firmAccountId: () => Number(optional("FIRM_ACCOUNT_ID", "108394")),

  // Minecraft UUIDs auto-granted GnomePay ADMIN (comma-separated).
  adminMcUuids: () =>
    (process.env.ADMIN_MC_UUIDS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

  // Minecraft UUIDs rooted as SUPER_ADMIN (the owner). Comma-separated, normally
  // just one. Takes precedence over ADMIN_MC_UUIDS. This is the SOLE source of the
  // unremovable owner role: the in-app admin panel can never grant or revoke it.
  // MUST be set on the WORKER service too (the role reconcile runs in the worker).
  superAdminMcUuids: () =>
    (process.env.SUPER_ADMIN_MC_UUIDS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

  /**
   * Per-site internal ops API config. Returns null when a site is not yet wired
   * (missing base URL or service token) - callers MUST treat that as
   * "skip this site" (fail-open), never as an error.
   */
  siteConfig: (site: SiteKey): SiteConfig | null => {
    const baseUrl = process.env[`${site}_BASE_URL`];
    const serviceToken = process.env[`${site}_SERVICE_TOKEN`];
    if (!baseUrl || !serviceToken || baseUrl.trim() === "" || serviceToken.trim() === "") {
      return null;
    }
    return { baseUrl: baseUrl.trim(), serviceToken: serviceToken.trim() };
  },

  /** The sites that are currently wired (have both a base URL and a token). */
  configuredSites(): SiteKey[] {
    return ALL_SITES.filter((s) => this.siteConfig(s) !== null);
  },

  // --- GnomeAds ---

  /** Master flag; when off, decide serves no-fill and the worker skips ad jobs. */
  adsEnabled: () => optional("ADS_ENABLED", "false") === "true",

  /** Minimum (and floor) price per ad served, whole-cent decimal string. */
  adsMinPrice: () => optional("ADS_MIN_PRICE", "0.02"),

  /** IANA timezone the daily budget resets in (viewer dayparting is separate). */
  adsDayTz: () => optional("ADS_DAY_TZ", "UTC"),

  /** HMAC secret for signing decision event tokens (impression/click beacons). */
  adsEventSecret: () => required("ADS_EVENT_SECRET"),

  /** Salt mixed into viewer-id hashing so a raw cookie never lands in the DB. */
  adsViewerSalt: () => optional("ADS_VIEWER_SALT", "gnomeads-viewer"),

  /**
   * Optional path to a MaxMind GeoLite2-City .mmdb for country + timezone
   * resolution. Unset => geo degrades to "unknown" (the eligibility rules treat
   * unknown country/tz as ineligible for targeted campaigns). Serving-platform
   * integration wires this; the core runs without it.
   */
  maxmindDbPath: () => process.env.MAXMIND_DB_PATH?.trim() || null,

  /**
   * Ad money is isolated in the GnomeBeacon firm (firm 3605), NOT GnomePay's
   * coordinator account (2231/108394). Advertiser deposits land in this account
   * and publisher payouts pay FROM it, both using the GnomeBeacon BUSINESS token.
   * When the account id is 0 (unset) or the token is empty, ingest + payouts are
   * disabled (decide/serving are unaffected). This isolation is what prevents the
   * shared-account deposit-sweep bug.
   */
  adsDepositAccountId: () => Number(optional("ADS_DEPOSIT_ACCOUNT_ID", "0")),
  adsDcapiToken: () => (process.env.ADS_DCAPI_TOKEN ?? "").trim(),
  /**
   * Case-insensitive substring identifying the recurring server balance-tax debit in a GnomeBeacon
   * posting's memo (live memo: "Weekly Corporate Balance Tax"). Such a debit is apportioned pro-rata
   * across the held ad float (advertiser credit + publisher earnings + surplus) instead of silently
   * shrinking surplus and risking a false-insolvency alert. See src/lib/ads/balance-tax.ts.
   */
  balanceTaxMemo: () => optional("BALANCE_TAX_MEMO", "balance tax").toLowerCase(),
  /** Display name of the deposit account, shown in the advertiser fund UI. */
  adsDepositAccountName: () => optional("ADS_DEPOSIT_ACCOUNT_NAME", "GnomeBeacon"),

  /**
   * Advertiser landing-page content policy (comma-separated, registrable domains,
   * host or any subdomain matches). ADS_LANDING_ALLOWLIST locks landings to named
   * domains for a controlled launch (empty => any domain, subject to the blocklist);
   * ADS_BLOCKED_DOMAINS is always enforced. The keyword blocklist lives in code.
   */
  adsLandingAllowlist: () =>
    (process.env.ADS_LANDING_ALLOWLIST ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  adsBlockedDomains: () =>
    (process.env.ADS_BLOCKED_DOMAINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),

  // --- GnomeWhisper (private estate analytics) ---

  /** Master flag; when off, every whisper job no-ops and syncs stop. */
  whisperEnabled: () => optional("WHISPER_ENABLED", "false") === "true",

  /**
   * Registry of DCAPI accounts the whisper sync pulls transaction feeds for:
   * JSON array of { label, accountId, token, kind: "PERSONAL" | "BUSINESS" }.
   * Read-only pulls; per-site firm tokens stay on their sites (site data arrives
   * via each site's analytics service route instead). Malformed JSON => [].
   */
  whisperAccounts: (): { label: string; accountId: number; token: string; kind: "PERSONAL" | "BUSINESS" }[] => {
    const raw = (process.env.WHISPER_ACCOUNTS_JSON ?? "").trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (a) =>
          a &&
          typeof a.label === "string" &&
          Number.isInteger(a.accountId) &&
          typeof a.token === "string" &&
          (a.kind === "PERSONAL" || a.kind === "BUSINESS"),
      );
    } catch {
      return [];
    }
  },

  /** GnomeStats market-context route. Unset => market sync skips (fail-open). */
  statsBaseUrl: () => (process.env.STATS_BASE_URL ?? "").trim(),
  statsServiceToken: () => (process.env.STATS_SERVICE_TOKEN ?? "").trim(),

  /** Shop owners for the live listing section (player UUIDs / GnomeStats firm ids). */
  whisperShopOwnerUuids: () =>
    (process.env.WHISPER_SHOP_OWNER_UUIDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  whisperShopFirmIds: () =>
    (process.env.WHISPER_SHOP_FIRM_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
};
