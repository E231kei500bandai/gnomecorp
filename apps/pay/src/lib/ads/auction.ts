import { Decimal } from "@/lib/money";
import { BID_INCREMENT } from "./constants";
import { hourInWindow, localHourIn } from "./daypart";

/**
 * Pure ad-selection: given the candidate campaigns eligible for a zone and the
 * request context, pick the winner and its whole-cent clearing price. No I/O here;
 * the caller does the DB filtering (budget/balance/frequency) and persistence;
 * this owns the targeting predicate and the generalized second-price rule so it
 * can be unit-tested exhaustively.
 */

export interface AuctionRequest {
  publisherSlug: string;
  zoneId: string;
  /** Resolved viewer country (ISO alpha-2) or null if unknown. */
  country: string | null;
  /** Resolved viewer IANA timezone or null if unknown. */
  viewerTz: string | null;
  /** Evaluation instant (injected so tests are deterministic). */
  now: Date;
}

export interface CandidateCampaign {
  id: string;
  maxBid: Decimal;
  zones: string[]; // targeted ad-unit ids on this campaign's publisher; empty = all its units
  countries: string[]; // ISO alpha-2; empty = worldwide
  daypartStart: number | null;
  daypartEnd: number | null;
  fixedStart: number | null;
  fixedEnd: number | null;
  fixedTz: string | null;
}

/** Does a candidate's targeting match the request? (Publisher/size/budget/freq are upstream.) */
export function matchesTargeting(c: CandidateCampaign, req: AuctionRequest): boolean {
  if (c.zones.length > 0 && !c.zones.includes(req.zoneId)) return false;

  // Country: empty = worldwide; unknown viewer country only matches untargeted.
  if (c.countries.length > 0) {
    if (!req.country || !c.countries.includes(req.country)) return false;
  }

  // Viewer-local dayparting: unknown tz => a windowed campaign is ineligible.
  if (c.daypartStart !== null && c.daypartEnd !== null) {
    if (!req.viewerTz) return false;
    const h = localHourIn(req.viewerTz, req.now);
    if (h === null || !hourInWindow(h, c.daypartStart, c.daypartEnd)) return false;
  }

  // Fixed absolute-time window (advertiser's tz), independent of the viewer.
  if (c.fixedStart !== null && c.fixedEnd !== null && c.fixedTz) {
    const h = localHourIn(c.fixedTz, req.now);
    if (h === null || !hourInWindow(h, c.fixedStart, c.fixedEnd)) return false;
  }

  return true;
}

export interface AuctionResult {
  campaignId: string;
  price: Decimal; // whole-cent clearing price
}

/**
 * Generalized second-price with a floor. Winner is the highest maxBid; it pays
 * min(winnerBid, secondBid + $0.01), clamped up to `floor` (ADS_MIN_PRICE) and
 * never above its own bid. Ties broken by `tieBreak` in [0,1) (caller injects
 * variety; no Math.random here). Returns null when no candidate is eligible.
 */
export function runAuction(
  candidates: CandidateCampaign[],
  req: AuctionRequest,
  floor: Decimal,
  tieBreak: number,
): AuctionResult | null {
  const eligible = candidates.filter((c) => matchesTargeting(c, req));
  if (eligible.length === 0) return null;

  // Highest bid wins; deterministic tie-break by a rotated pick among top bids.
  const topBid = eligible.reduce((m, c) => (c.maxBid.gt(m) ? c.maxBid : m), eligible[0].maxBid);
  const topBidders = eligible.filter((c) => c.maxBid.eq(topBid));
  const winner = topBidders[Math.floor(tieBreak * topBidders.length) % topBidders.length];

  // Second price = highest bid among everyone except the winner (could equal top
  // on a tie). Absent a second bidder, the winner pays the floor.
  const others = eligible.filter((c) => c !== winner);
  let price: Decimal;
  if (others.length === 0) {
    price = floor;
  } else {
    const second = others.reduce((m, c) => (c.maxBid.gt(m) ? c.maxBid : m), others[0].maxBid);
    price = second.plus(BID_INCREMENT);
  }

  // Clamp: never below the floor, never above the winner's own bid.
  if (price.lt(floor)) price = floor;
  if (price.gt(winner.maxBid)) price = winner.maxBid;

  return { campaignId: winner.id, price };
}
