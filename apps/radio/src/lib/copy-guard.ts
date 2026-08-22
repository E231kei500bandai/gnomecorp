/**
 * Runtime copy guard.
 *
 * scripts/check-copy.mjs enforces the estate typography rule on FILES, via a hook.
 * It cannot see a database row, and this station writes plenty of prose that never
 * touches a file: script bodies, asset titles, on-air credit names,
 * now-playing strings and worker-drafted bulletins. Those go on air and into
 * manifests, so they need the same rule enforced at the write.
 *
 * The table below is a deliberate duplicate of the one in scripts/check-copy.mjs,
 * in both raw-glyph and HTML-entity form. copy-guard.test.ts reads that script and
 * asserts the two tables are identical, so they cannot drift apart.
 *
 * Middot is allowed on purpose (the estate uses it as a separator), matching the
 * script. This file has no imports so it is safe on a client component too.
 */

// Assembled from char codes so this file passes its own check.
const cc = (n: number): string => String.fromCharCode(n);
const AMP = cc(38);

export interface BannedGlyph {
  /** Unicode codepoint. */
  code: number;
  label: string;
  /** Every HTML5 named alias that decodes to the glyph. */
  entities: readonly string[];
}

export const BANNED_GLYPHS: readonly BannedGlyph[] = [
  { code: 0x2014, label: "em dash", entities: ["mdash"] },
  { code: 0x2013, label: "en dash", entities: ["ndash"] },
  { code: 0x2018, label: "curly single quote", entities: ["lsquo", "OpenCurlyQuote"] },
  { code: 0x2019, label: "curly apostrophe", entities: ["rsquo", "rsquor", "CloseCurlyQuote"] },
  { code: 0x201c, label: "curly double quote", entities: ["ldquo", "OpenCurlyDoubleQuote"] },
  { code: 0x201d, label: "curly double quote", entities: ["rdquo", "rdquor", "CloseCurlyDoubleQuote"] },
  { code: 0x2026, label: "ellipsis character", entities: ["hellip", "mldr"] },
  { code: 0x2248, label: "approx sign", entities: ["asymp", "approx", "ap", "thickapprox", "TildeTilde"] },
];

interface StrNeedle {
  needle: string;
  label: string;
  entity: boolean;
}

interface ReNeedle {
  re: RegExp;
  label: string;
}

// Two matcher kinds, exactly as the script splits them. Literal needles (the raw
// glyph and the exact-case named entities) use indexOf; numeric character
// references need a regex per codepoint so leading zeros, an optional semicolon and
// hex case are all caught. Named entities stay case-sensitive and require the
// semicolon, because a bare or miscased form renders literally.
const STR_NEEDLES: StrNeedle[] = [];
const RE_NEEDLES: ReNeedle[] = [];

for (const { code, label, entities } of BANNED_GLYPHS) {
  STR_NEEDLES.push({ needle: cc(code), label, entity: false });
  for (const name of entities) STR_NEEDLES.push({ needle: AMP + name + ";", label, entity: true });
  const dec = String(code);
  const hex = code.toString(16);
  RE_NEEDLES.push({ re: new RegExp(AMP + "#0*" + dec + "(?![0-9])", "g"), label });
  RE_NEEDLES.push({ re: new RegExp(AMP + "#[xX]0*" + hex + "(?![0-9a-f])", "gi"), label });
}

export interface CopyViolation {
  label: string;
  /** True when the match was an HTML entity rather than the raw glyph. */
  entity: boolean;
  /** Character offset of the first occurrence. */
  index: number;
}

/** Every banned form present in `text`, first occurrence each, in text order. */
export function findBannedCopy(text: string): CopyViolation[] {
  if (!text) return [];
  const found: CopyViolation[] = [];
  for (const { needle, label, entity } of STR_NEEDLES) {
    const index = text.indexOf(needle);
    if (index >= 0) found.push({ label, entity, index });
  }
  for (const { re, label } of RE_NEEDLES) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) found.push({ label, entity: true, index: m.index });
  }
  return found.sort((a, b) => a.index - b.index);
}

export function hasBannedCopy(text: string): boolean {
  return findBannedCopy(text).length > 0;
}

/**
 * Throw unless `text` is clean. Call this on every string headed for the database
 * that a human will read back: a title, a script body, a topic, a bulletin draft.
 * `field` names the offending input in the message so the operator knows which box
 * to fix.
 */
export function assertCleanCopy(text: string | null | undefined, field = "text"): void {
  if (!text) return;
  const found = findBannedCopy(text);
  if (!found.length) return;
  const detail = found
    .map((v) => `${v.label}${v.entity ? " (HTML entity)" : ""} at ${v.index}`)
    .join(", ");
  throw new Error(
    `Banned typography in ${field}: ${detail}. Use a hyphen instead of a dash, straight quotes, and three periods instead of an ellipsis character.`,
  );
}

/** Same check across several named fields, so a form reports one error not five. */
export function assertCleanFields(fields: Record<string, string | null | undefined>): void {
  for (const [name, value] of Object.entries(fields)) assertCleanCopy(value, name);
}
