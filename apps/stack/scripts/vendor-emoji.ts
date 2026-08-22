import "dotenv/config";
import { mkdir, readFile, readdir, stat, writeFile, access } from "node:fs/promises";
import { join, extname } from "node:path";
import { AWARD_CATALOG, CUSTOM_AWARD_EMOJI } from "@/lib/awards/catalog";
import { twemojiCodepoints } from "@/lib/emoji-codepoints";

/**
 * Vendors the self-hosted Twemoji SVGs into public/emoji. It collects the codepoints
 * the app needs (the award catalog, the custom-tip glyph, and, with --scan, every
 * emoji literal in the source tree), then downloads any that are not already on disk
 * from the pinned Twemoji release. CC-BY 4.0; see public/emoji/ATTRIBUTION.txt.
 *
 *   npm run vendor:emoji            # catalog + custom glyph
 *   npm run vendor:emoji -- --scan  # also every emoji literal under src/
 *   npm run vendor:emoji -- --force # re-download even if the file exists
 */

const TAG = "15.1.0"; // jdecked/twemoji, matches GnomeStakes
const BASE = `https://cdn.jsdelivr.net/gh/jdecked/twemoji@${TAG}/assets/svg/`;
const OUT_DIR = join(process.cwd(), "public", "emoji");
const SRC_DIR = join(process.cwd(), "src");

const args = new Set(process.argv.slice(2));
const FORCE = args.has("--force");
const SCAN = args.has("--scan");

// Typographic symbols the scan picks up but Twemoji does not cover (and which render
// consistently everywhere). They are left as native glyphs, never wrapped in <Emoji>.
const SKIP_SCAN = new Set(["2630", "2605"]);

// Runs of emoji-related code points (pictographic, ZWJ, variation selector, skin
// tone). Each run maps to one Twemoji filename via twemojiCodepoints.
const EMOJI_RUN = /[\p{Extended_Pictographic}‍️\u{1f3fb}-\u{1f3ff}\u{1f1e6}-\u{1f1ff}]+/gu;

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function scanSourceCodepoints(): Promise<Set<string>> {
  const found = new Set<string>();
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "generated" || entry.name === "node_modules") continue;
        await walk(p);
      } else if ([".ts", ".tsx", ".css"].includes(extname(entry.name))) {
        const text = await readFile(p, "utf8");
        for (const m of text.matchAll(EMOJI_RUN)) {
          const cp = twemojiCodepoints(m[0]);
          // Skip bare digits / plain ascii that slipped through, lone selectors, and
          // the non-Twemoji typographic symbols that stay native.
          if (cp && /[a-f0-9]/.test(cp) && cp !== "fe0f" && cp !== "200d" && !SKIP_SCAN.has(cp)) found.add(cp);
        }
      }
    }
  }
  await walk(SRC_DIR);
  return found;
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });

  const codepoints = new Set<string>();
  for (const a of AWARD_CATALOG) codepoints.add(a.key);
  codepoints.add(twemojiCodepoints(CUSTOM_AWARD_EMOJI));
  if (SCAN) for (const cp of await scanSourceCodepoints()) codepoints.add(cp);

  const targets = [...codepoints].sort();
  let downloaded = 0;
  let skipped = 0;
  const failed: string[] = [];

  // Small batches to be polite to the CDN.
  const BATCH = 8;
  for (let i = 0; i < targets.length; i += BATCH) {
    await Promise.all(
      targets.slice(i, i + BATCH).map(async (cp) => {
        const file = join(OUT_DIR, `${cp}.svg`);
        if (!FORCE && (await exists(file))) {
          skipped++;
          return;
        }
        try {
          const res = await fetch(`${BASE}${cp}.svg`);
          if (!res.ok) {
            failed.push(`${cp} (HTTP ${res.status})`);
            return;
          }
          const body = await res.text();
          if (!body.includes("<svg")) {
            failed.push(`${cp} (not an SVG)`);
            return;
          }
          await writeFile(file, body, "utf8");
          downloaded++;
        } catch (err) {
          failed.push(`${cp} (${(err as Error).message})`);
        }
      }),
    );
  }

  const total = (await readdir(OUT_DIR)).filter((f) => f.endsWith(".svg")).length;
  console.log(`vendor-emoji: ${targets.length} needed, ${downloaded} downloaded, ${skipped} already present, ${total} total on disk.`);
  if (failed.length) {
    console.error(`MISSING from Twemoji ${TAG} (fix the catalog glyph or pick another):\n  ${failed.join("\n  ")}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
