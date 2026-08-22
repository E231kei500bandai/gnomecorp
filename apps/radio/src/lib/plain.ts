import type { AssetKind, TrackState } from "@/generated/prisma/enums";

/**
 * The studio's language. Every state, rotation, kind and switch the interface
 * shows a human goes through here, so the engine's vocabulary (states, category
 * codes, setting keys) never leaks onto a screen. The test for every string:
 * would the operator say it out loud to a friend?
 *
 * Pure data, importable from server and client components alike.
 */

export type Tone = "ok" | "attention" | "rest" | "off" | "neutral";

const TRACK_STATE: Record<TrackState, { label: string; tone: Tone }> = {
  DRAFT: { label: "Processing", tone: "neutral" },
  UPLOADING: { label: "Uploading", tone: "neutral" },
  UPLOADED: { label: "Processing", tone: "neutral" },
  SCANNING: { label: "Processing", tone: "neutral" },
  PENDING_REVIEW: { label: "Needs a listen", tone: "attention" },
  IN_REVIEW: { label: "Needs a listen", tone: "attention" },
  CHANGES_REQUESTED: { label: "Needs another pass", tone: "attention" },
  REJECTED: { label: "Rejected", tone: "off" },
  APPROVED: { label: "Approved", tone: "ok" },
  READY: { label: "Ready", tone: "ok" },
  IN_ROTATION: { label: "In rotation", tone: "ok" },
  RESTING: { label: "Resting", tone: "rest" },
  RIGHTS_HOLD: { label: "On hold", tone: "off" },
  PULLED: { label: "Off air", tone: "off" },
  RETIRED: { label: "Retired", tone: "rest" },
  WITHDRAWN: { label: "Withdrawn", tone: "rest" },
};

export function trackState(state: string): { label: string; tone: Tone } {
  return TRACK_STATE[state as TrackState] ?? { label: state.toLowerCase().replace(/_/g, " "), tone: "neutral" };
}

/** Rotation codes, in the operator's words. Unknown codes fall back to themselves. */
const ROTATION: Record<string, { label: string; blurb: string }> = {
  A: { label: "Heavy", blurb: "Plays every few hours" },
  B: { label: "Medium", blurb: "A few times a day" },
  C: { label: "Light", blurb: "Around once a day" },
  NEW: { label: "New", blurb: "Fresh, gets guaranteed early plays" },
  RECURRENT: { label: "Recurrent", blurb: "Recently off the new list" },
  GOLD: { label: "Archive", blurb: "An occasional throwback" },
};

export function rotation(code: string | null): { label: string; blurb: string } | null {
  if (!code) return null;
  return ROTATION[code] ?? { label: code, blurb: "" };
}

const KIND: Record<AssetKind, string> = {
  MUSIC: "Song",
  IDENT: "Ident",
  SWEEPER: "Sweeper",
  LINER: "Liner",
  JINGLE: "Jingle",
  BED: "Music bed",
  STINGER: "Stinger",
  DROP: "Drop",
  PROMO: "Promo",
  SPOT: "Ad spot",
  SKIT: "Skit",
  DJ_SOLO: "DJ bit",
  SONG_INTRO: "Song intro",
  GENERAL_CHATTER: "Chatter",
  TIME_OF_DAY: "Time of day",
  LINK_TO_BREAK: "Into the break",
  LINK_TO_NEWS: "Into the news",
  NEWS: "News",
  MARKET_WRAP: "Market wrap",
  EVERGREEN: "Evergreen",
  FILLER: "Filler",
  CALIBRATION: "Calibration",
};

export function kindLabel(kind: string): string {
  return KIND[kind as AssetKind] ?? kind.toLowerCase().replace(/_/g, " ");
}

const END_TYPE: Record<string, string> = {
  COLD: "Ends dead",
  FADE: "Fades out",
  SEGUE: "Mixes into the next",
};

export function endTypeLabel(endType: string): string {
  return END_TYPE[endType] ?? endType.toLowerCase();
}

const SWITCH: Record<string, { label: string; blurb: string }> = {
  station_off: { label: "Station off air", blurb: "Listeners drop to the evergreen loop" },
  compile_paused: { label: "Pause schedule building", blurb: "The log stops extending; what is built still plays" },
  publish_paused: { label: "Pause going live", blurb: "Built hours stop reaching listeners" },
  render_paused: { label: "Pause audio processing", blurb: "Uploads queue but nothing renders" },
  submissions_paused: { label: "Pause new uploads", blurb: "The studio refuses new files" },
};

export function switchLabel(key: string): { label: string; blurb: string } {
  return SWITCH[key] ?? { label: key.replace(/_/g, " "), blurb: "" };
}
