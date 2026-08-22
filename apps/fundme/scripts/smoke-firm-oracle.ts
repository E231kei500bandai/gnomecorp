/**
 * Money-SAFE smoke for the firm-existence oracle (dcapi.firmExists). Posts a
 * to-firm transfer with amount "0", which the Treasury validates firm-FIRST and
 * then rejects on the amount - so NO money ever moves. Asserts a known firm maps
 * to true (INVALID_AMOUNT) and a bogus name maps to false (FIRM_NOT_FOUND).
 *
 * Run: npx tsx scripts/smoke-firm-oracle.ts
 */
import "dotenv/config";
import { dcapi } from "@/lib/dcapi/client";

async function main() {
  const known = "GnomeCorp"; // a firm we know exists
  const bogus = "Zzz_NotARealFirm_Qwerty_9931";

  const a = await dcapi.firmExists(known);
  console.log(`firmExists(${JSON.stringify(known)}) = ${a}   (expect true)`);

  const b = await dcapi.firmExists(bogus);
  console.log(`firmExists(${JSON.stringify(bogus)}) = ${b}   (expect false)`);

  if (a !== true || b !== false) {
    console.error("ORACLE MISMATCH - do not ship firm payout until this is true/false.");
    process.exit(1);
  }
  console.log("oracle OK - no money moved (amount 0).");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
