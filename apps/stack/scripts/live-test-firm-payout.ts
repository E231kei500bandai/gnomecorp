/**
 * LIVE $0.01 firm-payout test against prod. Moves REAL money (one transfer of the
 * given amount from the firm account to the named firm, debiting the user wallet).
 * Env (set by the caller, never committed): DATABASE_URL=<prod public>,
 * DCAPI_BUSINESS_TOKEN, FIRM_ACCOUNT_ID, DCAPI_BASE_URL.
 *   npx tsx scripts/live-test-firm-payout.ts <userId> [firm=GnomeCorp] [amount=0.01]
 */
import { requestFirmPayout } from "@/lib/firm-payouts";

async function main() {
  const userId = process.argv[2];
  const firm = process.argv[3] ?? "GnomeCorp";
  const amount = process.argv[4] ?? "0.01";
  if (!userId) throw new Error("usage: tsx scripts/live-test-firm-payout.ts <userId> [firm] [amount]");
  console.log(`[live-test] firm payout: user=${userId} firm=${firm} amount=${amount}`);
  const res = await requestFirmPayout(userId, firm, amount, true);
  console.log("[live-test] result:", JSON.stringify(res));
  process.exit(res.status === "SENT" ? 0 : 2);
}

main().catch((e) => {
  console.error("[live-test] ERROR", e);
  process.exit(1);
});
