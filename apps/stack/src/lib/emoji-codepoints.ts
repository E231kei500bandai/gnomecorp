/**
 * Maps an emoji glyph to its Twemoji asset basename. Pure and dependency-free, so
 * both the <Emoji> component and the build-time vendoring script share one source
 * of truth for the filename (a mismatch would render a broken image).
 *
 * The name is the hyphen-joined lowercase code points. Twemoji keeps the U+FE0F
 * variation selector only inside ZWJ sequences, so for a plain (non-ZWJ) emoji the
 * selector is dropped.
 */
export function twemojiCodepoints(emoji: string): string {
  const cps = Array.from(emoji, (ch) => ch.codePointAt(0)!.toString(16));
  return (cps.includes("200d") ? cps : cps.filter((c) => c !== "fe0f")).join("-");
}
