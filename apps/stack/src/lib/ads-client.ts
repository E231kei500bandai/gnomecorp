import "@/lib/server-guard";
import { env } from "@/lib/env";

/**
 * Ad serving config for the GnomePay-hosted <AdUnit> iframe. There is no decide
 * call and no token here anymore: the ad unit is a fixed-size iframe served by
 * GnomePay ("<base>/ads/unit?pub=<slug>&placement=..."), which runs the auction,
 * renders the banner, and fires the viewability beacon from inside the frame. This
 * side only decides WHETHER to render the iframe (enabled + admin gate) and with
 * WHAT public parameters. Reads env, so it stays server-only; the resolved values
 * are handed to the client <AdUnit> as props. See docs/gnome-ads-plan.md (in the
 * GnomeStats repo).
 */

export interface AdsConfig {
  enabled: boolean;
  adminOnly: boolean;
  baseUrl: string;
  publisherSlug: string;
}

export function adsConfig(): AdsConfig {
  return {
    enabled: env.adsEnabled(),
    adminOnly: env.adsAdminOnly(),
    baseUrl: env.adsBaseUrl().replace(/\/+$/, ""),
    publisherSlug: env.adsPublisherSlug(),
  };
}
