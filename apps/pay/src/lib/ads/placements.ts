/**
 * Standard ad units (Danbo model). Four placements: header/footer × desktop/mobile.
 * Desktop is a 728x90 leaderboard; mobile is a 300x250 rectangle. Pure data, safe
 * to import from client or server. Zone ids are "<publisherSlug>.<placement key>".
 */

export type Device = "desktop" | "mobile";
export type PlacementEnum = "DESKTOP_HEADER" | "DESKTOP_FOOTER" | "MOBILE_HEADER" | "MOBILE_FOOTER" | "WATCH_EARN";

export interface PlacementDef {
  key: string; // url/zone-id segment, e.g. "desktop-footer"
  enum: PlacementEnum;
  name: string;
  device: Device;
  position?: "header" | "footer"; // a header/footer banner; standalone placements (e.g. Watch & Earn) omit it
  width: number;
  height: number;
}

/** The four standard header/footer banners every new publisher gets by default. */
export const DEFAULT_PLACEMENTS: PlacementDef[] = [
  { key: "desktop-header", enum: "DESKTOP_HEADER", name: "Desktop header", device: "desktop", position: "header", width: 728, height: 90 },
  { key: "desktop-footer", enum: "DESKTOP_FOOTER", name: "Desktop footer", device: "desktop", position: "footer", width: 728, height: 90 },
  { key: "mobile-header", enum: "MOBILE_HEADER", name: "Mobile header", device: "mobile", position: "header", width: 300, height: 250 },
  { key: "mobile-footer", enum: "MOBILE_FOOTER", name: "Mobile footer", device: "mobile", position: "footer", width: 300, height: 250 },
];

/**
 * Custom placements assigned to SPECIFIC publishers, NOT auto-seeded onto every one
 * (a publisher whose surface only fits one slot, e.g. a rewarded "Watch & Earn" modal).
 */
export const CUSTOM_PLACEMENTS: PlacementDef[] = [
  { key: "watch-earn", enum: "WATCH_EARN", name: "Watch & Earn", device: "mobile", width: 300, height: 250 },
];

/** Full registry the ad-unit route + owner dashboard resolve keys/enums against. */
export const PLACEMENTS: PlacementDef[] = [...DEFAULT_PLACEMENTS, ...CUSTOM_PLACEMENTS];

export const PLACEMENT_BY_KEY = new Map(PLACEMENTS.map((p) => [p.key, p]));
export const PLACEMENT_BY_ENUM = new Map(PLACEMENTS.map((p) => [p.enum, p]));

/** The two distinct banner sizes an advertiser may need to supply. */
export interface AdSize {
  key: string; // "728x90"
  width: number;
  height: number;
  label: string;
  device: Device;
}
export const AD_SIZES: AdSize[] = [
  { key: "728x90", width: 728, height: 90, label: "Desktop leaderboard", device: "desktop" },
  { key: "300x250", width: 300, height: 250, label: "Mobile rectangle", device: "mobile" },
];

export function sizeKey(width: number, height: number): string {
  return `${width}x${height}`;
}

/** Zone id for a publisher + placement, e.g. "stats.desktop-footer". */
export function zoneId(publisherSlug: string, placementKey: string): string {
  return `${publisherSlug}.${placementKey}`;
}

/**
 * A short, advertiser-facing summary of the ad slots a publisher offers, built from
 * its LIVE zones so a site with only a custom placement (e.g. a Watch & Earn slot)
 * reads correctly instead of claiming header/footer banners it does not run.
 */
export function describePlacements(
  zones: { placement: string; width: number; height: number; name: string }[],
): string {
  const defs = zones
    .map((z) => PLACEMENT_BY_ENUM.get(z.placement as PlacementEnum))
    .filter((d): d is PlacementDef => !!d);
  if (defs.length === 0) return "No ad slots are set up yet.";

  const parts: string[] = [];

  // Standard header/footer banners: summarize by size and the positions in use.
  const banners = defs.filter((d) => d.position);
  if (banners.length) {
    const sizeBits: string[] = [];
    if (banners.some((d) => d.device === "desktop")) sizeBits.push("desktop 728x90");
    if (banners.some((d) => d.device === "mobile")) sizeBits.push("mobile 300x250");
    const posBits: string[] = [];
    if (banners.some((d) => d.position === "header")) posBits.push("header");
    if (banners.some((d) => d.position === "footer")) posBits.push("footer");
    parts.push(`${sizeBits.join(" and ")} ${banners.length === 1 ? "banner" : "banners"}, ${posBits.join(" and ")}`);
  }

  // Custom placements (e.g. a rewarded Watch & Earn slot): name them with their size.
  for (const d of defs.filter((d) => !d.position)) {
    parts.push(`${d.name}, ${d.width}x${d.height}`);
  }

  return `${parts.join(". ")}.`;
}

/**
 * Inline enhancement appended to generated snippets: appends the viewer's IANA
 * timezone to each marked (data-gnomeads) iframe's src, so viewer-local dayparted
 * campaigns are eligible on partner sites. The iframes carry a real src, so hosts
 * that strip or never execute <script> (CMS sanitizers, innerHTML injection) still
 * serve, just without tz (dayparted campaigns ineligible). Skipping any src that
 * already carries tz= keeps the loop idempotent when several snippets (each
 * carrying this script) share a page.
 */
const TZ_BOOTSTRAP =
  `<script>(function(){var tz="";try{tz=Intl.DateTimeFormat().resolvedOptions().timeZone||""}catch(e){}` +
  `if(!tz)return;var f=document.querySelectorAll("iframe[data-gnomeads]");for(var i=0;i<f.length;i++){` +
  `var s=f[i].getAttribute("src")||"";if(s&&s.indexOf("tz=")===-1){` +
  `f[i].src=s+"&tz="+encodeURIComponent(tz)}}})()</script>`;

/** The iframe embed code a publisher drops into their site for one placement. */
export function embedSnippet(origin: string, slug: string, p: PlacementDef): string {
  return (
    `<iframe data-gnomeads src="${origin}/ads/unit?pub=${slug}&placement=${p.key}"` +
    ` width="${p.width}" height="${p.height}"` +
    ` style="border:0;overflow:hidden;max-width:100%" scrolling="no" title="Sponsored"></iframe>` +
    TZ_BOOTSTRAP
  );
}

/**
 * Responsive snippet for one position (header/footer): shows the desktop
 * 728x90 on wide screens and the mobile 300x250 on narrow ones, with no script for
 * the publisher to wire up. Both iframes are lazy so the display:none one is never
 * in the viewport and never loads (only the shown size decides an ad).
 */
export function responsiveEmbedSnippet(origin: string, slug: string, position: "header" | "footer"): string {
  const cls = `gb-${position}`;
  const d = `${origin}/ads/unit?pub=${slug}&placement=desktop-${position}`;
  const m = `${origin}/ads/unit?pub=${slug}&placement=mobile-${position}`;
  return (
    `<div class="${cls}" style="text-align:center">` +
    `<iframe class="gbd" loading="lazy" data-gnomeads src="${d}" width="728" height="90" style="border:0;overflow:hidden;max-width:100%" scrolling="no" title="Sponsored"></iframe>` +
    `<iframe class="gbm" loading="lazy" data-gnomeads src="${m}" width="300" height="250" style="border:0;overflow:hidden" scrolling="no" title="Sponsored"></iframe>` +
    `<style>.${cls} .gbm{display:none}@media(max-width:767px){.${cls} .gbd{display:none}.${cls} .gbm{display:inline-block}}</style>` +
    TZ_BOOTSTRAP +
    `</div>`
  );
}
