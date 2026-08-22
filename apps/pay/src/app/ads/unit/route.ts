import { randomBytes } from "node:crypto";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { decide } from "@/lib/ads/decide";
import { hashViewer } from "@/lib/ads/token";
import { PLACEMENT_BY_KEY, zoneId } from "@/lib/ads/placements";
import { allowUnit } from "@/lib/ads/ratelimit";
import { dayKeyUtc } from "@/lib/ads/daykey";
import { isServingPaused } from "@/lib/settings";

export const dynamic = "force-dynamic";

/**
 * The universal ad-unit embed. A publisher drops in a fixed-size iframe:
 *
 *   <iframe src="https://gnomepay.org/ads/unit?pub=stats&placement=desktop-header"
 *           width="728" height="90" style="border:0" scrolling="no"></iframe>
 *
 * We run the auction server-side (no token; the publisher is the public slug),
 * render the winning banner at its exact size, and fire the viewability beacon
 * from inside the frame. The host does not style anything; the frame is the ad.
 * A no-fill renders transparent and posts a "nofill" message so the host may
 * collapse the reserved space. Viewer identity is a partitioned (CHIPS) cookie so
 * frequency capping works cross-site without leaking across top-level sites.
 */

const VID_COOKIE = "gads_vid";
const YEAR = 31_536_000;

function clientIp(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim() || null;
  return req.headers.get("x-real-ip");
}

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  const m = new RegExp("(?:^|; )" + name + "=([^;]*)").exec(raw);
  return m ? decodeURIComponent(m[1]!) : null;
}

function htmlResponse(body: string, headers: Record<string, string>): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

/** Restrict who may frame us to the publisher's own origin (+ our own). */
function frameHeaders(baseUrl: string | null): Record<string, string> {
  let origin: string | null = null;
  if (baseUrl) {
    try {
      origin = new URL(baseUrl).origin;
    } catch {
      origin = null;
    }
  }
  const ancestors = ["https://gnomepay.org"];
  if (origin) {
    ancestors.push(origin);
    // A publisher commonly serves on BOTH the apex and the www host with neither
    // redirecting to the other (e.g. gnomestats.com + www.gnomestats.com). The
    // configured baseUrl names only one, so a viewer on the sibling host would have
    // the frame silently blocked. Allow the www<->apex sibling of the same origin.
    try {
      const u = new URL(origin);
      const sibling = u.hostname.startsWith("www.")
        ? u.hostname.slice(4)
        : `www.${u.hostname}`;
      const siblingOrigin = `${u.protocol}//${sibling}${u.port ? `:${u.port}` : ""}`;
      if (siblingOrigin !== origin) ancestors.push(siblingOrigin);
    } catch {
      // origin came from URL() above, so this won't throw; guard is belt-and-braces.
    }
  }
  // Only lock framing down once we know the publisher's origin; otherwise stay
  // open so a not-yet-configured site still renders during rollout.
  return origin ? { "Content-Security-Policy": `frame-ancestors ${ancestors.join(" ")}` } : {};
}

const nofillDoc = (placement: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}</style></head><body><script>try{parent.postMessage({source:"gnomeads",placement:${JSON.stringify(placement)},status:"nofill"},"*")}catch(e){}</script></body></html>`;

/**
 * Shown when the slot has no paid ad but the publisher is real (pending review, or
 * active with unsold inventory). A neutral, host-agnostic "your ad here" tile so the
 * publisher can see the embed is wired up and the space promotes the ad program
 * instead of collapsing. Posts "fill" so the host keeps the slot; no beacon (nothing
 * is billed).
 */
function houseDoc(placement: string, w: number, h: number): string {
  const advertiseUrl = "https://gnomepay.org/ads";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>
html,body{margin:0;padding:0;overflow:hidden;background:transparent}
a.house{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;width:${w}px;height:${h}px;box-sizing:border-box;border:1px dashed rgba(130,130,130,.45);border-radius:6px;text-decoration:none;font-family:system-ui,-apple-system,sans-serif;color:#8a8a8a;background:transparent;text-align:center;padding:4px}
a.house .t{font-size:13px;font-weight:600;color:#6b7280}
a.house .s{font-size:10px;opacity:.85}
</style></head><body>
<a class="house" href="${advertiseUrl}" target="_blank" rel="noopener nofollow">
<span class="t">Your ad here</span>
<span class="s">Advertise with GnomeBeacon &rarr;</span>
</a>
<script>try{parent.postMessage({source:"gnomeads",placement:${JSON.stringify(placement)},status:"fill",width:${w},height:${h}},"*")}catch(e){}</script>
</body></html>`;
}

function fillDoc(opts: {
  placement: string;
  width: number;
  height: number;
  imageUrl: string;
  clickUrl: string;
  decisionId: string;
  eventToken: string;
}): string {
  const { placement, width: w, height: h, imageUrl, clickUrl, decisionId, eventToken } = opts;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>
html,body{margin:0;padding:0;overflow:hidden;background:transparent}
a.gaad{display:block;position:relative;width:${w}px;height:${h}px;text-decoration:none}
a.gaad img{display:block;width:${w}px;height:${h}px;object-fit:contain;border:0}
a.gaad .lbl{position:absolute;top:0;right:0;background:rgba(0,0,0,.55);color:#fff;font:10px/1.5 system-ui,-apple-system,sans-serif;padding:0 4px;border-bottom-left-radius:3px;letter-spacing:.02em;pointer-events:none}
</style></head><body>
<a class="gaad" id="gaad" href="${clickUrl}" target="_blank" rel="noopener nofollow sponsored">
<img src="${imageUrl}" width="${w}" height="${h}" alt="Sponsored" draggable="false">
<span class="lbl">Ad</span>
</a>
<script>(function(){
var DID=${JSON.stringify(decisionId)},TOK=${JSON.stringify(eventToken)},PL=${JSON.stringify(placement)};
try{parent.postMessage({source:"gnomeads",placement:PL,status:"fill",width:${w},height:${h}},"*")}catch(e){}
var fired=false;
function beacon(){if(fired)return;fired=true;var u="/api/ads/v1/event",b=JSON.stringify({decisionId:DID,token:TOK});
try{if(navigator.sendBeacon){var bl=new Blob([b],{type:"text/plain"});if(navigator.sendBeacon(u,bl))return;}}catch(e){}
try{fetch(u,{method:"POST",body:b,headers:{"content-type":"text/plain"},keepalive:true})}catch(e){}}
var el=document.getElementById("gaad");
if("IntersectionObserver" in window){var t=null;var o=new IntersectionObserver(function(es){es.forEach(function(e){
var vis=e.isIntersecting&&e.intersectionRatio>=0.5;
if(vis&&!t&&!fired){t=setTimeout(function(){t=null;beacon();},1000);}else if(!vis&&t){clearTimeout(t);t=null;}});},{threshold:[0,0.5,1]});o.observe(el);}
else{setTimeout(beacon,1000);}
})();</script>
</body></html>`;
}

type ServeKind = "paid" | "house" | "nofill";

/**
 * Serving stats + embed health, written after the response so they never delay or
 * break a serve: AdServeDay counts every attributable request by outcome, and
 * Zone.lastServedAt (the publisher embed-health signal) moves only when the zone
 * row itself served. Both writes are best-effort; a failure is dropped.
 */
function track(publisherId: string, zone: string, kind: ServeKind, zoneServed: boolean): void {
  after(async () => {
    const day = dayKeyUtc(new Date());
    try {
      await prisma.adServeDay.upsert({
        where: { publisherId_zone_day: { publisherId, zone, day } },
        create: {
          publisherId,
          zone,
          day,
          requests: 1,
          paidFills: kind === "paid" ? 1 : 0,
          houseFills: kind === "house" ? 1 : 0,
          noFills: kind === "nofill" ? 1 : 0,
        },
        update: {
          requests: { increment: 1 },
          ...(kind === "paid"
            ? { paidFills: { increment: 1 } }
            : kind === "house"
              ? { houseFills: { increment: 1 } }
              : { noFills: { increment: 1 } }),
        },
      });
    } catch {
      // stats are best-effort
    }
    if (zoneServed) {
      try {
        await prisma.zone.update({ where: { id: zone }, data: { lastServedAt: new Date() } });
      } catch {
        // best-effort
      }
    }
  });
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const pub = (url.searchParams.get("pub") ?? "").trim();
  const placementKey = (url.searchParams.get("placement") ?? "").trim();
  const tz = (url.searchParams.get("tz") ?? "").trim().slice(0, 64) || null;

  const placement = PLACEMENT_BY_KEY.get(placementKey);
  if (!pub || !placement) return htmlResponse(nofillDoc(placementKey || "unknown"), {});

  let publisher: { id: string; status: string; baseUrl: string | null } | null;
  try {
    publisher = await prisma.publisher.findUnique({
      where: { slug: pub },
      select: { id: true, status: true, baseUrl: true },
    });
  } catch (err) {
    // DB unreachable: we can't even tell who the publisher is, so collapse; a raw
    // 500 would leave a broken frame on the host page.
    console.error("[ads:unit] publisher lookup failed", err);
    return htmlResponse(nofillDoc(placement.key), {});
  }
  const frame = frameHeaders(publisher?.baseUrl ?? null);
  // Unknown, paused, or rejected publisher: collapse (nothing to show).
  if (!publisher || (publisher.status !== "ACTIVE" && publisher.status !== "PENDING")) {
    return htmlResponse(nofillDoc(placement.key), frame);
  }
  const zid = zoneId(pub, placement.key);
  const house = () => htmlResponse(houseDoc(placement.key, placement.width, placement.height), frame);

  // The publisher must actively offer THIS placement (a retired/absent zone collapses,
  // not a house tile) so a publisher only serves the placements it supports.
  let zone: { status: string } | null;
  try {
    zone = await prisma.zone.findUnique({ where: { id: zid }, select: { status: true } });
  } catch (err) {
    // Publisher is real but the DB dropped mid-request: keep the slot warm, bill nothing.
    console.error("[ads:unit] zone lookup failed", err);
    return house();
  }
  if (!zone || zone.status !== "ACTIVE") {
    track(publisher.id, zid, "nofill", false);
    return htmlResponse(nofillDoc(placement.key), frame);
  }

  // Pending publisher: not serving paid ads yet, but show the house tile so the
  // publisher can confirm their embed is live.
  if (publisher.status === "PENDING") {
    track(publisher.id, zid, "house", true);
    return house();
  }

  // Admin kill switch: keep slots warm with the house tile, mint no decisions.
  if (await isServingPaused()) {
    track(publisher.id, zid, "house", true);
    return house();
  }

  // Bound how fast one source can mint decisions (each reserves its clearing price
  // against the winner's budget for 10 minutes): over the cap, the unbilled house
  // tile serves and no decision is created.
  if (!allowUnit(publisher.id, clientIp(req))) {
    track(publisher.id, zid, "house", true);
    return house();
  }

  // Stable partitioned viewer id for frequency capping (set on first view).
  let vid = readCookie(req, VID_COOKIE);
  const setCookie: Record<string, string> = {};
  if (!vid) {
    vid = randomBytes(16).toString("hex");
    setCookie["Set-Cookie"] = `${VID_COOKIE}=${vid}; Path=/; Max-Age=${YEAR}; Secure; HttpOnly; SameSite=None; Partitioned`;
  }

  let result = null;
  try {
    result = await decide({
      publisherSlug: pub,
      zoneId: zid,
      viewerHash: hashViewer(vid),
      ip: clientIp(req),
      tz,
    });
  } catch (err) {
    // A decide failure (DB error mid-auction) must never blank the slot; fall
    // through to the house tile, which bills nothing.
    console.error("[ads:unit] decide failed", err);
  }

  // Active but unsold, OR a paid fill we must not serve open-framed (no publisher
  // origin means no frame-ancestors lock, so the paid unit could be embedded on any
  // site and its impressions laundered). Either way show the house tile, which bills nothing.
  if (!result || !frame["Content-Security-Policy"]) {
    track(publisher.id, zid, "house", true);
    return htmlResponse(houseDoc(placement.key, placement.width, placement.height), { ...frame, ...setCookie });
  }

  track(publisher.id, zid, "paid", true);
  return htmlResponse(
    fillDoc({
      placement: placement.key,
      width: result.width,
      height: result.height,
      imageUrl: result.imageUrl,
      clickUrl: result.clickUrl,
      decisionId: result.decisionId,
      eventToken: result.eventToken,
    }),
    { ...frame, ...setCookie },
  );
}
