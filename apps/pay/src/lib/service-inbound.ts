import "@/lib/server-guard";
import { timingSafeEqual } from "node:crypto";
import { env, ALL_SITES, type SiteKey } from "@/lib/env";

/**
 * Authenticate + identify a SITE calling GnomePay's inbound ops endpoints
 * (publish a link, resolve the canonical link). Each site presents its own
 * service token as `Authorization: Bearer <token>`; the token itself identifies
 * which site is calling (each site has a distinct secret). Returns the matched
 * SiteKey, or null if no configured site's token matches.
 */
export function authenticateInboundSite(req: Request): SiteKey | null {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1]?.trim() ?? "";
  if (!token) return null;

  for (const site of ALL_SITES) {
    const cfg = env.siteConfig(site);
    if (cfg && safeEqual(token, cfg.serviceToken)) return site;
  }
  return null;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
