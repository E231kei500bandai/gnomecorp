import "@/lib/server-guard";
import { env, type SiteKey } from "@/lib/env";
import type { ExportItem, ExportResponse } from "./types";

/**
 * Reads a site's read-only export endpoint, paginating through every page with
 * the site's service token. Returns [] for a site that isn't wired yet
 * (fail-open) - the caller simply skips it.
 */

const EXPORT_PATH = "/api/gnomepay/export";
const PAGE_LIMIT = 200;

export async function fetchAllSiteExport(site: SiteKey): Promise<ExportItem[]> {
  const cfg = env.siteConfig(site);
  if (!cfg) return [];

  const base = cfg.baseUrl.replace(/\/+$/, "");
  const out: ExportItem[] = [];
  let cursor: string | null = null;

  for (;;) {
    const url = new URL(base + EXPORT_PATH);
    url.searchParams.set("limit", String(PAGE_LIMIT));
    if (cursor) url.searchParams.set("cursor", cursor);

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${cfg.serviceToken}`, Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`GnomePay export ${site} failed: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    const data = (await res.json()) as ExportResponse;
    out.push(...data.items);
    if (!data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return out;
}

const BALANCE_PATH = "/api/gnomepay/balance";

/**
 * Live wallet balance for ONE user on ONE site (used by the live-on-read unified
 * view). Fail-open: returns null on any error (site down, timeout, not wired) so
 * the caller falls back to the cached value. 4s timeout keeps the page snappy.
 */
export async function fetchSiteUserBalance(site: SiteKey, siteUserId: string): Promise<string | null> {
  const cfg = env.siteConfig(site);
  if (!cfg) return null;
  try {
    const url = new URL(cfg.baseUrl.replace(/\/+$/, "") + BALANCE_PATH);
    url.searchParams.set("siteUserId", siteUserId);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${cfg.serviceToken}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { balance?: string };
    return typeof data.balance === "string" ? data.balance : null;
  } catch {
    return null;
  }
}
