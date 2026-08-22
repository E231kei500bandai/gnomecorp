import "dotenv/config";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import {
  SINGLETON,
  ensureCoreAccounts,
  getPublicationAccountId,
  getSingletonId,
  getUserAccountId,
  getUserBalance,
  postTransaction,
} from "@/lib/ledger";
import { addInterval, awardSpendXp, chargeWalletToPublication } from "@/lib/purchases";
import { tickSubscriptions } from "@/lib/billing";

/**
 * Real-DB smoke of the recurring-subscription billing engine. Creates a throwaway
 * creator + reader + publication + tier, then drives subscribe -> renew ->
 * past-due -> expire, asserting ledger conservation and escrow == Σ paid net.
 *   npx tsx scripts/smoke-billing.ts
 * Run on a LOCAL dev DB (it writes test rows). Reset the DB afterward.
 */

let failures = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.error(`  FAIL ${msg}`);
    failures++;
  }
}
async function balByKey(key: string): Promise<Decimal> {
  const a = await prisma.ledgerAccount.findUnique({ where: { key }, select: { balance: true } });
  return a ? money(a.balance.toString()) : new Decimal(0);
}
async function totalOfAllBalances(): Promise<Decimal> {
  const rows = await prisma.ledgerAccount.findMany({ select: { balance: true } });
  return rows.reduce((s, r) => s.plus(money(r.balance.toString())), new Decimal(0));
}
async function deposit(userId: string, amount: string) {
  const userAcct = await getUserAccountId(userId);
  const ext = await getSingletonId(SINGLETON.EXTERNAL);
  await postTransaction({
    type: LedgerTxnType.DEPOSIT,
    memo: "smoke deposit",
    postings: [
      { accountId: ext, amount: money(amount).negated() },
      { accountId: userAcct, amount: money(amount) },
    ],
  });
}
async function drainWallet(userId: string) {
  const bal = await getUserBalance(userId);
  if (bal.lte(0)) return;
  const userAcct = await getUserAccountId(userId);
  const ext = await getSingletonId(SINGLETON.EXTERNAL);
  await postTransaction({
    type: LedgerTxnType.WITHDRAWAL,
    memo: "smoke drain",
    postings: [
      { accountId: userAcct, amount: bal.negated() },
      { accountId: ext, amount: bal },
    ],
  });
}

async function main() {
  await ensureCoreAccounts();
  const tag = `smoke-${Date.now().toString(36)}`;

  const creator = await prisma.user.create({ data: { name: `${tag}-creator`, role: "USER" } });
  const reader = await prisma.user.create({ data: { name: `${tag}-reader`, role: "USER" } });
  const pub = await prisma.publication.create({
    data: { slug: tag, ownerId: creator.id, title: "Smoke Times", description: "test", about: "test", category: "News", status: "ACTIVE", subscriptionsEnabled: true },
  });
  const tier = await prisma.subscriptionTier.create({
    data: { publicationId: pub.id, name: "Supporter", description: "t", monthlyPrice: "10.00", level: 0 },
  });
  await getPublicationAccountId(pub.id);

  const feeStart = await balByKey("FEE");
  const escrowKey = `PUBLICATION:${pub.id}`;

  console.log("\n[1] deposit 100 to reader wallet, then subscribe (first charge 10.00)");
  await deposit(reader.id, "100.00");
  assert((await getUserBalance(reader.id)).eq(money("100.00")), "reader wallet = 100.00 after deposit");

  // Subscribe (mirror subscribeAction's core).
  const price = money("10.00");
  await prisma.$transaction(async (tx) => {
    const charge = await chargeWalletToPublication(tx, { userId: reader.id, publicationId: pub.id, gross: price, txnType: LedgerTxnType.SUBSCRIPTION, memo: "smoke sub" });
    const now = new Date();
    const sub = await tx.subscription.create({
      data: { publicationId: pub.id, subscriberId: reader.id, tierId: tier.id, interval: "MONTHLY", priceAmount: "10.00", status: "ACTIVE", autoRenew: true, currentPeriodStart: now, currentPeriodEnd: addInterval(now, "MONTHLY"), lastChargeAt: now },
    });
    await tx.subscriptionCharge.create({ data: { subscriptionId: sub.id, gross: toMoneyString(charge.gross), fee: toMoneyString(charge.fee), net: toMoneyString(charge.net), periodStart: now, periodEnd: addInterval(now, "MONTHLY"), status: "PAID", ledgerTxnId: charge.ledgerTxnId } });
    await tx.publication.update({ where: { id: pub.id }, data: { subscriberCount: { increment: 1 } } });
    await awardSpendXp(tx, reader.id, charge.net);
  });
  const sub = await prisma.subscription.findFirstOrThrow({ where: { subscriberId: reader.id } });

  assert((await getUserBalance(reader.id)).eq(money("90.00")), "reader wallet = 90.00 after first charge");
  assert((await balByKey(escrowKey)).eq(money("10.00")), "publication escrow = 10.00 (no platform fee, net = gross)");
  assert((await balByKey("FEE")).minus(feeStart).eq(money("0.00")), "FEE unchanged (no platform fee)");

  console.log("\n[2] force period end into the past, run a billing tick -> renewal");
  await prisma.subscription.update({ where: { id: sub.id }, data: { currentPeriodEnd: new Date(Date.now() - 60_000) } });
  let res = await tickSubscriptions();
  assert(res.renewed === 1, "tick renewed 1 subscription");
  assert((await getUserBalance(reader.id)).eq(money("80.00")), "reader wallet = 80.00 after renewal");
  assert((await balByKey(escrowKey)).eq(money("20.00")), "escrow = 20.00 after second charge");
  const afterRenew = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
  assert(afterRenew.status === "ACTIVE" && afterRenew.currentPeriodEnd.getTime() > Date.now(), "subscription ACTIVE with a future period end");

  console.log("\n[3] drain wallet, force due, tick -> PAST_DUE (charge fails)");
  await drainWallet(reader.id);
  assert((await getUserBalance(reader.id)).eq(money("0.00")), "reader wallet drained to 0.00");
  await prisma.subscription.update({ where: { id: sub.id }, data: { currentPeriodEnd: new Date(Date.now() - 60_000), lastChargeAt: new Date(Date.now() - 7 * 60 * 60 * 1000) } });
  res = await tickSubscriptions();
  assert(res.pastDue === 1, "tick marked 1 subscription PAST_DUE");
  assert((await balByKey(escrowKey)).eq(money("20.00")), "escrow unchanged on a failed charge");
  const pastDue = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
  assert(pastDue.status === "PAST_DUE" && pastDue.failedAttempts === 1, "status PAST_DUE, failedAttempts = 1");
  assert((await prisma.subscriptionCharge.count({ where: { subscriptionId: sub.id, status: "FAILED" } })) === 1, "one FAILED charge recorded");

  console.log("\n[4] push past the grace window, tick -> EXPIRED");
  await prisma.subscription.update({ where: { id: sub.id }, data: { currentPeriodEnd: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), lastChargeAt: new Date(Date.now() - 7 * 60 * 60 * 1000) } });
  res = await tickSubscriptions();
  assert(res.expired === 1, "tick expired 1 subscription");
  const expired = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id }, include: { publication: true } });
  assert(expired.status === "EXPIRED", "status EXPIRED");
  assert(expired.publication.subscriberCount === 0, "publication subscriberCount decremented to 0");

  console.log("\n[5] invariants");
  const escrow = await balByKey(escrowKey);
  const paidNet = await prisma.subscriptionCharge.aggregate({ _sum: { net: true }, where: { subscriptionId: sub.id, status: "PAID" } });
  assert(escrow.eq(money((paidNet._sum.net ?? 0).toString())), "escrow == Σ PAID charge net (20.00)");
  const grand = await totalOfAllBalances();
  assert(grand.eq(money("0.00")), `all ledger balances sum to zero (double-entry); got ${toMoneyString(grand)}`);

  // Cleanup the domain rows (ledger postings/accounts intentionally remain; reset the DB after).
  await prisma.publication.delete({ where: { id: pub.id } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [creator.id, reader.id] } } }).catch(() => {});

  console.log(`\n${failures === 0 ? "PASS" : "FAIL"} - billing smoke (${failures} failures)`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
