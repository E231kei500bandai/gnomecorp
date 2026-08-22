/**
 * Fixed cover-crop focal positions for an animated banner. An animated GIF/WebP is
 * fitted to the slot with sharp `fit: cover`, and the advertiser picks which part is
 * kept via one of these gravities. sharp's smart strategies (attention/entropy) throw
 * on multi-page images, so only fixed gravities are allowed. Each `key` is BOTH the
 * sharp position string and (via `css`) a CSS object-position, so the browser preview
 * (object-fit: cover) mirrors the server crop exactly. Pure + client-safe.
 */
export const CROP_POSITIONS = [
  { key: "left top", css: "left top" },
  { key: "top", css: "center top" },
  { key: "right top", css: "right top" },
  { key: "left", css: "left center" },
  { key: "centre", css: "center" },
  { key: "right", css: "right center" },
  { key: "left bottom", css: "left bottom" },
  { key: "bottom", css: "center bottom" },
  { key: "right bottom", css: "right bottom" },
] as const;

export type CropPosition = (typeof CROP_POSITIONS)[number]["key"];
export const DEFAULT_CROP_POSITION: CropPosition = "centre";

const KEYS = new Set<string>(CROP_POSITIONS.map((p) => p.key));

/** Coerce an untrusted form value to a known gravity, defaulting to centre. */
export function normalizeCropPosition(v: unknown): CropPosition {
  return typeof v === "string" && KEYS.has(v) ? (v as CropPosition) : DEFAULT_CROP_POSITION;
}

/** CSS object-position matching a gravity, for the live crop preview. */
export function cropCss(key: CropPosition): string {
  return CROP_POSITIONS.find((p) => p.key === key)?.css ?? "center";
}
