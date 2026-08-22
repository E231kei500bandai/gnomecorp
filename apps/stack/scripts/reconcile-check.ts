import "dotenv/config";
import { reconcile } from "@/lib/reconcile";
import { prisma } from "@/lib/db";

async function main() {
  const r = await reconcile();
  console.log(JSON.stringify(r, null, 2));
  console.log(`\nRECONCILE: ${r.ok ? "BALANCED" : "DRIFT"} (drift ${r.drift})`);
  await prisma.$disconnect();
  process.exit(r.ok ? 0 : 1);
}
main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
