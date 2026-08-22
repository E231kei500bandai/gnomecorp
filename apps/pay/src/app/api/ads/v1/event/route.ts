import { NextResponse, after } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { verifyEvent, hashViewer, hashEquals } from "@/lib/ads/token";
import { confirmImpression } from "@/lib/ads/events";
import { allowEvent, allowBeaconIp } from "@/lib/ads/ratelimit";
import { dayKeyUtc } from "@/lib/ads/daykey";

export const dynamic = "force-dynamic";

/**
 * Public viewability beacon: POST /api/ads/v1/event { decisionId, token }.
 *
 * The (decisionId, token) pair is necessarily visible in the served iframe, so the
 * HMAC alone can't prove a beacon is genuine. Four gates, all required, before an
 * impression bills; anything short returns 204 (the beacon is fire-and-forget and
 * must never leak whether a bill occurred):
 *   1. HMAC over decisionId: the decision was really served by us.
 *   2. Sec-Fetch-Site same-origin: the browser says this fired from our own frame.
 *   3. gads_vid match: the request carries the partitioned HttpOnly viewer cookie
 *      whose hash equals the viewerHash this decision was served to. A scraper who
 *      lifts (decisionId, token) from the HTML cannot read that cookie, so a forged
 *      beacon from another browser or curl fails here.
 *   4. Per-(publisher, ip) velocity cap: bounds how fast one source can mint.
 * An ip-only pre-cap sits between 1 and 2, ahead of any DB read, so a replay flood
 * of a scraped pair is bounded before it costs anything.
 * Idempotency (the atomic impressionAt claim in confirmImpression) still stops
 * replay of a beacon that passed every gate; the funding re-check caps spend.
 */

const bodySchema = z.object({
  decisionId: z.string().min(1).max(64),
  token: z.string().min(1).max(128),
});

const VID_COOKIE = "gads_vid";

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  const m = new RegExp("(?:^|; )" + name + "=([^;]*)").exec(raw);
  return m ? decodeURIComponent(m[1]!) : null;
}

function clientIp(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim() || null;
  return req.headers.get("x-real-ip");
}

export async function POST(req: Request): Promise<NextResponse> {
  const json = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);
  if (parsed.success) {
    // Fire-and-forget for the client (always 204), but never swallow silently: a
    // thrown confirm (deadlock abort, tx failure) must be observable, not an invisible
    // lost impression.
    await handle(req, parsed.data.decisionId, parsed.data.token).catch((e) => {
      console.error("[ads] event beacon handler failed", e);
    });
  }
  return new NextResponse(null, { status: 204 });
}

/**
 * Gate-rejection counter (AdServeDay.beaconRejects), written after the response:
 * a systemic beacon failure (blocked CHIPS cookies, a rotated ADS_EVENT_SECRET on
 * cached iframes) becomes visible on the serving-health page instead of reading as
 * no-traffic. Best-effort; a failed write is dropped.
 */
function trackReject(publisherId: string, zone: string): void {
  after(async () => {
    const day = dayKeyUtc(new Date());
    try {
      await prisma.adServeDay.upsert({
        where: { publisherId_zone_day: { publisherId, zone, day } },
        create: { publisherId, zone, day, beaconRejects: 1 },
        update: { beaconRejects: { increment: 1 } },
      });
    } catch {
      // best-effort counter
    }
  });
}

async function handle(req: Request, decisionId: string, token: string): Promise<void> {
  if (!verifyEvent(decisionId, token)) return;

  // Ip-only pre-cap BEFORE any DB work: (decisionId, token) is scrapeable from any
  // served iframe, so a cookie-less replay flood must be bounded here, not by the
  // per-publisher limiter it never reaches. Over the cap is silent (no counter):
  // a flood must not fabricate beacon-health rejects.
  if (!allowBeaconIp(clientIp(req))) return;

  // Loaded up front so the gates below can attribute a rejection to the publisher +
  // zone the decision was served for. The HMAC has already vouched for the id, so
  // this lookup is bounded by decisions we really served.
  const d = await prisma.adDecision.findUnique({
    where: { id: decisionId },
    select: { viewerHash: true, publisherId: true, zone: true },
  });
  if (!d) return;

  const sfs = req.headers.get("sec-fetch-site");
  if (sfs && sfs !== "same-origin") return trackReject(d.publisherId, d.zone);

  const vid = readCookie(req, VID_COOKIE);
  if (!vid) return trackReject(d.publisherId, d.zone);

  if (!d.viewerHash || !hashEquals(hashViewer(vid), d.viewerHash)) return trackReject(d.publisherId, d.zone);

  if (!allowEvent(d.publisherId, clientIp(req))) return trackReject(d.publisherId, d.zone);

  await confirmImpression(decisionId);
}
