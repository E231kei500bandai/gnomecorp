import { getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { adsConfig } from "@/lib/ads-client";
import { AdUnitFrames } from "./ad-unit-frames";

/**
 * A standard ad placement (header or footer). Renders nothing unless ads are
 * enabled AND - during validation (ADS_ADMIN_ONLY) - the viewer is a site admin,
 * so regular users see nothing until we flip the flag. When it renders, it emits a
 * fixed-size GnomePay iframe (desktop 728x90 / mobile 300x250 for this slot). All
 * serving, billing, and viewability happen inside that iframe on gnomepay.org.
 */
export async function AdUnit({ slot }: { slot: "header" | "footer" }) {
  const cfg = adsConfig();
  if (!cfg.enabled) return null;

  if (cfg.adminOnly) {
    const user = await getCurrentUser();
    if (!isSiteAdmin(user?.role)) return null;
  }

  return <AdUnitFrames baseUrl={cfg.baseUrl} publisher={cfg.publisherSlug} slot={slot} />;
}
