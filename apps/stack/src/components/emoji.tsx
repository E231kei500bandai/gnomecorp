import { clsx } from "clsx";
import { twemojiCodepoints } from "@/lib/emoji-codepoints";

/**
 * Renders an emoji as a self-hosted Twemoji SVG so it looks identical on every
 * browser and OS. The native emoji font is bypassed entirely, which fixes glyphs
 * that older system fonts render as a "tofu" box or a different picture.
 *
 * Assets live in /public/emoji/{codepoint}.svg (see public/emoji/ATTRIBUTION.txt
 * and scripts/vendor-emoji.ts). Server-component safe (no hooks or state), so it
 * works in both server and client components.
 */
export function Emoji({
  e,
  label,
  className,
}: {
  /** The emoji character(s), e.g. "🪙". */
  e: string;
  /** Accessible name. Omit for decorative icons (rendered aria-hidden). */
  label?: string;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- tiny inline icon, not a content image
    <img
      src={`/emoji/${twemojiCodepoints(e)}.svg`}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      draggable={false}
      className={clsx("emoji", className)}
    />
  );
}
