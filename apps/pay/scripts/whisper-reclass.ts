/**
 * Run or preview the classification replay.
 *
 *   npx tsx --env-file=.env scripts/whisper-reclass.ts --dry     preview one batch
 *   npx tsx --env-file=.env scripts/whisper-reclass.ts           replay until drained
 *
 * The first replay after the machinery lands MUST report 0 changed rows. That is
 * the seed: it proves the replay reproduces what is stored today, so every later
 * rule change is measured against a known-good baseline rather than against a
 * classifier that had already quietly diverged.
 */
import { prisma } from "@/lib/db";
import { whisperClassify } from "@/lib/whisper/classify-job";

async function main() {
  const dryRun = process.argv.includes("--dry");
  let scanned = 0;
  let changed = 0;
  const all = new Map<string, { rows: number; gross: string }>();

  for (let pass = 0; pass < 40; pass++) {
    const r = await whisperClassify({ dryRun });
    if ("skipped" in r) {
      console.log("WHISPER_ENABLED is off, nothing to do");
      return;
    }
    scanned += r.scanned;
    changed += r.changed;
    for (const t of r.transitions) {
      const key = `${t.from}${t.fromSub ? `/${t.fromSub}` : ""} -> ${t.to}${t.toSub ? `/${t.toSub}` : ""}`;
      const prev = all.get(key) ?? { rows: 0, gross: "0.00" };
      all.set(key, { rows: prev.rows + t.rows, gross: t.gross });
    }
    console.log(`pass ${pass + 1}: scanned ${r.scanned}, changed ${r.changed}, remaining ${r.remaining}`);
    if (dryRun || r.remaining === 0 || r.scanned === 0) break;
  }

  console.log(`\ntotal scanned ${scanned}, changed ${changed}${dryRun ? " (dry run, nothing written)" : ""}`);
  if (all.size === 0) {
    console.log("no transitions: the replay reproduces the stored classes exactly");
  } else {
    console.log("\ntransitions:");
    for (const [k, v] of [...all].sort((a, b) => b[1].rows - a[1].rows)) {
      console.log(`  ${k.padEnd(46)} ${String(v.rows).padStart(6)} rows  ${v.gross.padStart(16)}`);
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
