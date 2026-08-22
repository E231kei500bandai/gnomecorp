import { Decimal } from "@/lib/money";

/**
 * Fixed GnomeAds constants (the tunable ones live in env: ADS_MIN_PRICE,
 * ADS_DAY_TZ). See docs/gnome-ads-plan.md.
 */

/** Second-price increment: winner pays min(bid, second + this). */
export const BID_INCREMENT = new Decimal("0.01");

/** A served decision is billable only until it expires (viewability window). */
export const DECISION_TTL_MS = 10 * 60 * 1000;

/** Publisher revenue share, basis points. Flat 50/50 for every publisher. */
export const REV_SHARE_BPS = 5000;

/**
 * Hold a self-serve partner's earnings this many hours before the payout dispatcher
 * sends them, so a full fraud-monitor + review cycle can run (and an admin can
 * suspend a bad partner) before money leaves on an irreversible transfer. First-party
 * sites keep 0 (trusted). See the payoutDelayHours gate in payouts.ts.
 */
export const PARTNER_PAYOUT_DELAY_HOURS = 24;

/** Unflushed advertiser spend is batched into a ledger entry at/above this. */
export const SPEND_FLUSH_THRESHOLD = new Decimal("0.01");

/** Banner upload cap (bytes) for a STATIC creative. */
export const MAX_IMAGE_BYTES = 512 * 1024;

/**
 * Animated creatives (animated GIF / animated WebP) are stored and served verbatim
 * so they keep their animation, so they get a higher byte cap than a flat static
 * banner. This asset is streamed from Postgres on every non-edge-cached impression,
 * so the cap is a real per-impression egress cost; 1 MB is generous for a tasteful
 * 728x90 / 300x250 loop while staying a hard, one-place-tunable ceiling.
 */
export const MAX_ANIMATED_IMAGE_BYTES = 1024 * 1024;

/**
 * Bounds on a stored animation's DECODED cost, which the byte cap alone cannot bound
 * (GIF LZW / WebP VP8L compression ratios are effectively unbounded, so a <1 MB file
 * can decode to hundreds of MB across frames). Enforced by a decode-free block-walk in
 * validateImageForSize, so a frame bomb can never be stored and served per impression.
 * The frame cap also keeps a loop short enough for a human reviewer to scrub.
 */
export const MAX_ANIMATED_FRAMES = 60;
export const MAX_ANIMATED_PIXELS = 20_000_000; // total decoded pixels = canvasW * canvasH * frames

/**
 * Bounds for the SERVER-SIDE animated resize (sharp): when an advertiser uploads an
 * animated GIF/WebP that is not the exact slot size, the web service scales it to fit
 * and re-encodes it, keeping the animation. These bound the input we are willing to
 * DECODE (unlike the caps above, which bound the stored/served output). A frame bomb
 * is rejected from metadata before any pixel work.
 */
export const MAX_ANIMATED_INPUT_BYTES = 8 * 1024 * 1024; // pre-decode input cap
export const MAX_DECODE_PIXELS = 24_000_000; // total input pixels = width * pageHeight * frames (bounds peak RSS + decode time of a single serialized job)

/** Payout memo target length (DCAPI's real cap is undocumented; stay well under). */
export const MEMO_MAX = 140;
export const CAMPAIGN_NAME_IN_MEMO_MAX = 40;
