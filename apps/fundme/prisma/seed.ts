import "dotenv/config";
import { ensureCoreAccounts } from "@/lib/ledger";
import { prisma } from "@/lib/db";

async function main(): Promise<void> {
  await ensureCoreAccounts();
  const counts = await prisma.ledgerAccount.groupBy({ by: ["type"], _count: true });
  console.log("Core ledger accounts ensured:", JSON.stringify(counts));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
