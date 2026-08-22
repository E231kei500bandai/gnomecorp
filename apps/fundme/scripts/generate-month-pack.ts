import "dotenv/config";
import { resolvePeriod, currentMonthKey } from "@/lib/period";
import { generateReportPack } from "@/lib/report-packs";

/**
 * Freeze a financial report pack (the retained tax-exemption artifact) for a
 * period. Defaults to the current month; pass "all" for the inception-to-date
 * "initial" packet, or a "YYYY-MM" / "YYYY-Qn" / "YYYY" key.
 *
 *   npx tsx scripts/generate-month-pack.ts            # current month (monthly)
 *   npx tsx scripts/generate-month-pack.ts 2026-06    # June 2026
 *   npx tsx scripts/generate-month-pack.ts all        # initial inception->now
 */
async function main(): Promise<void> {
  const arg = process.argv.slice(2)[0]?.trim();
  const period = resolvePeriod(arg || currentMonthKey());
  const kind = period.key === "all" ? "initial" : "monthly";
  const pack = await generateReportPack(period, kind);
  console.log(`Frozen ${kind} pack ${pack.id} for "${pack.label}"`);
  console.log(`  content hash (SHA-256): ${pack.contentHash}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
