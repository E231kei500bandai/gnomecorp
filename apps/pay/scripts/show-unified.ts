/** Verify the live-on-read unified view for a GnomePay user (hits each site live). */
import { getUnifiedBalancesForUser } from "@/lib/identity";

async function main() {
  const userId = process.argv[2];
  if (!userId) throw new Error("usage: tsx scripts/show-unified.ts <gnomepay userId>");
  const r = await getUnifiedBalancesForUser(userId);
  console.log(JSON.stringify(r, null, 2));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
