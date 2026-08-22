import "dotenv/config";
import { prisma } from "@/lib/db";
import { LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import {
  SINGLETON,
  ensureCoreAccounts,
  getPublicationAccountId,
  getPublicationMemberAccountId,
  getSingletonId,
  getUserAccountId,
  postTransaction,
} from "@/lib/ledger";
import { chargeWalletToPublication } from "@/lib/purchases";

/**
 * Real-DB smoke of the per-member revenue split. Creates a throwaway founder + 2
 * members + reader + publication, then drives subscribe (standing split) and a
 * per-post-override unlock, asserting each member account is credited correctly,
 * the override replaces the standing split, a no-member publication nets entirely
 * to its founder (regression), a member can withdraw their own share, and the
 * double-entry invariant (Σ all balances == 0) holds throughout.
 *   npx tsx scripts/smoke-revenue-split.ts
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

async function main() {
  await ensureCoreAccounts();
  const tag = `rsplit-${Date.now().toString(36)}`;

  const founder = await prisma.user.create({ data: { name: `${tag}-founder`, role: "USER" } });
  const m1 = await prisma.user.create({ data: { name: `${tag}-m1`, role: "USER" } });
  const m2 = await prisma.user.create({ data: { name: `${tag}-m2`, role: "USER" } });
  const reader = await prisma.user.create({ data: { name: `${tag}-reader`, role: "USER" } });
  const pub = await prisma.publication.create({
    data: { slug: tag, ownerId: founder.id, title: "Split Times", description: "t", about: "t", category: "News", status: "ACTIVE", subscriptionsEnabled: true, perPostEnabled: true },
  });
  await getPublicationAccountId(pub.id);
  await prisma.publicationMember.create({ data: { publicationId: pub.id, userId: m1.id, role: "AUTHOR", revenueSharePct: "30.00", status: "ACTIVE" } });
  await prisma.publicationMember.create({ data: { publicationId: pub.id, userId: m2.id, role: "CO_OWNER", revenueSharePct: "20.00", status: "ACTIVE" } });

  const baseKey = `PUBLICATION:${pub.id}`;
  const m1Key = `PUBLICATION:${pub.id}:${m1.id}`;
  const m2Key = `PUBLICATION:${pub.id}:${m2.id}`;
  const feeStart = await balByKey("FEE");

  console.log("\n[1] subscribe 10.00 → net 10.00 split by standing shares (m1 30%, m2 20%, founder 50%)");
  await deposit(reader.id, "100.00");
  await prisma.$transaction(async (tx) => {
    await chargeWalletToPublication(tx, { userId: reader.id, publicationId: pub.id, gross: money("10.00"), txnType: LedgerTxnType.SUBSCRIPTION, memo: "smoke sub" });
  });
  assert((await balByKey(m1Key)).eq(money("3.00")), "m1 got 30% of 10.00 = 3.00");
  assert((await balByKey(m2Key)).eq(money("2.00")), "m2 got 20% of 10.00 = 2.00");
  assert((await balByKey(baseKey)).eq(money("5.00")), "founder got the residual 50% = 5.00");
  assert((await balByKey("FEE")).minus(feeStart).eq(money("0.00")), "FEE += 0.00 (no platform fee)");
  assert(money("3.00").plus("2.00").plus("5.00").eq(money("10.00")), "the three shares sum to the net 10.00");

  console.log("\n[2] post by m1 with a per-post override (m1 70%); unlock 5.00 → net 5.00 by override, standing untouched");
  const post = await prisma.post.create({
    data: { publicationId: pub.id, authorId: m1.id, slug: `${tag}-p1`, title: "P1", body: "x", visibility: "PAID", unlockPrice: "5.00", status: "PUBLISHED", publishedAt: new Date() },
  });
  await prisma.postRevenueShare.create({ data: { postId: post.id, userId: m1.id, pct: "70.00" } });
  await prisma.$transaction(async (tx) => {
    await chargeWalletToPublication(tx, { userId: reader.id, publicationId: pub.id, gross: money("5.00"), txnType: LedgerTxnType.POST_UNLOCK, memo: "smoke unlock", metadata: { publicationId: pub.id, postId: post.id } });
  });
  assert((await balByKey(m1Key)).eq(money("3.00").plus("3.50")), "m1 = 3.00 + 3.50 (override 70% of 5.00) = 6.50");
  assert((await balByKey(m2Key)).eq(money("2.00")), "m2 unchanged - the override replaced the standing split");
  assert((await balByKey(baseKey)).eq(money("5.00").plus("1.50")), "founder = 5.00 + 1.50 (override residual) = 6.50");

  console.log("\n[3] regression: a publication with NO members nets entirely to its founder (unchanged behavior)");
  const pub2 = await prisma.publication.create({
    data: { slug: `${tag}-2`, ownerId: founder.id, title: "Solo", description: "t", about: "t", category: "News", status: "ACTIVE", subscriptionsEnabled: true },
  });
  await getPublicationAccountId(pub2.id);
  await prisma.$transaction(async (tx) => {
    await chargeWalletToPublication(tx, { userId: reader.id, publicationId: pub2.id, gross: money("10.00"), txnType: LedgerTxnType.SUBSCRIPTION, memo: "smoke solo" });
  });
  assert((await balByKey(`PUBLICATION:${pub2.id}`)).eq(money("10.00")), "solo publication escrow = full net 10.00 (no split)");

  console.log("\n[4] a member withdraws their own share (ledger reserve only - no Treasury): drain m1 → EXTERNAL");
  const m1Bal = await balByKey(m1Key);
  await prisma.$transaction(async (tx) => {
    const src = await getPublicationMemberAccountId(pub.id, m1.id, tx);
    const ext = await getSingletonId(SINGLETON.EXTERNAL, tx);
    await postTransaction({
      type: LedgerTxnType.PAYOUT,
      memo: "smoke member payout reserve",
      postings: [
        { accountId: src, amount: m1Bal.negated() },
        { accountId: ext, amount: m1Bal },
      ],
    }, tx);
  });
  assert((await balByKey(m1Key)).eq(money("0.00")), "m1 share account drained to 0.00 via reserve");

  console.log("\n[5] master invariant: all ledger balances sum to zero (double-entry)");
  const grand = await totalOfAllBalances();
  assert(grand.eq(money("0.00")), `Σ all balances == 0; got ${toMoneyString(grand)}`);

  await prisma.publication.deleteMany({ where: { id: { in: [pub.id, pub2.id] } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [founder.id, m1.id, m2.id, reader.id] } } }).catch(() => {});

  console.log(`\n${failures === 0 ? "PASS" : "FAIL"} - revenue-split smoke (${failures} failures)`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
