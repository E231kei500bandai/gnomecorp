import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BANNED_GLYPHS, assertCleanCopy, assertCleanFields, findBannedCopy, hasBannedCopy } from "@/lib/copy-guard";

// Assembled from char codes: writing a banned glyph or entity literally here would
// trip the file hook this module exists to extend.
const ch = (n: number) => String.fromCharCode(n);
const AMP = ch(38);
const EM_DASH = ch(0x2014);
const CURLY_APOS = ch(0x2019);
const MIDDOT = ch(0x00b7);

const SCRIPT = fileURLToPath(new URL("../../../../scripts/check-copy.mjs", import.meta.url));

/**
 * The whole point of this file: the runtime table and the file-scanner table are two
 * copies of one rule, and a glyph added to one and not the other is a silent hole.
 * Parse the script's BANNED array out of its source (importing it would run its CLI
 * and call process.exit) and demand an exact match.
 */
function parseScriptTable(): { code: number; label: string; entities: string[] }[] {
  const src = readFileSync(SCRIPT, "utf8");
  const body = src.slice(src.indexOf("const BANNED = ["), src.indexOf("];", src.indexOf("const BANNED = [")));
  const rows = [...body.matchAll(/\[0x([0-9a-f]+),\s*'([^']*)',\s*\[([^\]]*)\]\]/gi)];
  return rows.map((m) => ({
    code: parseInt(m[1], 16),
    label: m[2],
    entities: [...m[3].matchAll(/'([^']*)'/g)].map((e) => e[1]),
  }));
}

describe("copy guard table parity with scripts/check-copy.mjs", () => {
  const scriptTable = parseScriptTable();

  it("parses a non-trivial table out of the script", () => {
    expect(scriptTable.length).toBeGreaterThan(4);
  });

  it("covers the same codepoints, labels and entity aliases", () => {
    expect(BANNED_GLYPHS.map((g) => ({ code: g.code, label: g.label, entities: [...g.entities] }))).toEqual(scriptTable);
  });
});

describe("findBannedCopy", () => {
  it("passes clean prose", () => {
    expect(findBannedCopy("Late show, 2 to 4am. Straight quotes only.")).toEqual([]);
    expect(hasBannedCopy("nothing wrong here")).toBe(false);
  });

  it("allows middot, which the estate uses as a separator", () => {
    expect(findBannedCopy(`Now playing ${MIDDOT} GnomeRadio`)).toEqual([]);
  });

  it("catches a raw glyph", () => {
    const found = findBannedCopy(`Overnight ${EM_DASH} unattended`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ label: "em dash", entity: false });
  });

  it("catches a named entity", () => {
    const found = findBannedCopy(`It${AMP}rsquo;s late`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ label: "curly apostrophe", entity: true });
  });

  it("catches decimal and hex numeric references, padded or not, either case", () => {
    for (const ref of ["#8212;", "#0008212", "#x2014;", "#X02014;"]) {
      expect(findBannedCopy(`a${AMP}${ref}b`).map((v) => v.label)).toContain("em dash");
    }
  });

  it("does not fire on a longer number that merely starts with a banned codepoint", () => {
    expect(findBannedCopy(`${AMP}#82121;`)).toEqual([]);
  });

  it("reports every distinct violation, in text order", () => {
    const found = findBannedCopy(`${CURLY_APOS} then ${EM_DASH}`);
    expect(found.map((v) => v.label)).toEqual(["curly apostrophe", "em dash"]);
  });
});

describe("assertCleanCopy", () => {
  it("accepts empty and clean input", () => {
    expect(() => assertCleanCopy(null, "title")).not.toThrow();
    expect(() => assertCleanCopy("", "title")).not.toThrow();
    expect(() => assertCleanCopy("Morning drive", "title")).not.toThrow();
  });

  it("throws naming the field and the glyph", () => {
    expect(() => assertCleanCopy(`Morning ${EM_DASH} drive`, "title")).toThrow(/title/);
    expect(() => assertCleanCopy(`Morning ${EM_DASH} drive`, "title")).toThrow(/em dash/);
  });

  it("checks several fields at once", () => {
    expect(() => assertCleanFields({ title: "fine", body: `bad ${EM_DASH}` })).toThrow(/body/);
    expect(() => assertCleanFields({ title: "fine", body: "also fine" })).not.toThrow();
  });
});
