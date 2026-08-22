/** Run a full balance refresh against prod (re-pulls each wired site's export). */
import { refreshAllBalances } from "@/lib/balances";

async function main() {
  const n = await refreshAllBalances();
  console.log(`refreshed ${n} site links`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
