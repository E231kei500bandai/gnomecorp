import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { dcapi, DcapiError } from "@/lib/dcapi/client";
import type { TransactionItem } from "@/lib/dcapi/types";
import { env } from "@/lib/env";
import { LedgerAccountType, LedgerTxnType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, apportion, money, toMoneyString } from "@/lib/money";
import {
  SINGLETON,
  InsufficientFundsError,
  ensureCoreAccounts,
  getSingletonId,
  getUserAccountId,
  postTransaction,
  type Tx,
} from "@/lib/ledger";
import { expireStaleVerifications, finalizeLink } from "@/lib/verification";
import { ESTATE_SETTLEMENT_TAG } from "@/lib/firm-payouts";
import { audit } from "@/lib/audit";
import { publishUserLinkToGnomePay } from "@/lib/gnomepay-client";

/**
 * Treasury ingestion: turns new postings on the GnomeFundMe custodial account
 * (107024) into ledger movements.
 *
 *  incoming (+) from a LINKED uuid             -> DEPOSIT  (EXTERNAL -> USER wallet)
 *  incoming (+) matching a pending challenge   -> VERIFICATION link + first deposit
 *  incoming (+) from a known system uuid       -> FIRM_REVENUE (EXTERNAL -> OPERATING)
 *  incoming (+) otherwise                      -> UNATTRIBUTED (admin resolves)
 *  outgoing (-) matching a wallet withdrawal   -> WITHDRAWAL_CONFIRM      (already reserved)
 *  outgoing (-) matching a campaign payout     -> CAMPAIGN_PAYOUT_CONFIRM (already reserved)
 *  outgoing (-) matching a firm withdrawal     -> FIRM_WITHDRAWAL_CONFIRM (already reserved)
 *  outgoing (-) matching a player firm payout  -> FIRM_PAYOUT_CONFIRM     (already reserved)
 *  outgoing (-) otherwise                      -> FIRM_OUTFLOW (manual firm spend)
 *
 * EVERY money-out path must be matched here before falling through to
 * FIRM_OUTFLOW, or that outflow would be recorded twice (the reserve + a
 * duplicate mirror), corrupting the ledger. Matching is by Treasury txn id and,
 * because that id is written back only after the send returns, by the record id
 * carried in the transfer memo. A new outflow path must put its id in the memo.
 *
 * Idempotent: every posting is guarded by ProcessedPosting (unique postingId).
 * The cursor is bootstrapped PAST all history on first run so we never ingest
 * the firm's pre-launch backlog.
 */

// Known non-player system actors (from DCAPI probing - see DCAPI/notes.md).
const SYSTEM_UUIDS = new Set<string>([
  "00000000-0000-0000-0000-000000000001", // treasury / salary / ingest
  "c5b0ffff-ffff-fffe-ffff-fffffffffffe", // ChestShop
]);

const PAGE_LIMIT = 50;
const MAX_PAGES = 40; // safety cap per poll

export interface PollResult {
  bootstrapped: boolean;
  processed: number;
  newCursor: string | null;
  kinds: Record<string, number>;
}

/**
 * Cheap liveness probe of the Treasury API, used by the worker to auto-lock the
 * site when it's unreachable. Returns true when reachable. A non-transient error
 * (e.g. a 4xx) means the API is up but rejecting the request, so we DON'T treat
 * that as down (avoids auto-locking on an auth/logic misconfig).
 */
export async function probeTreasury(): Promise<boolean> {
  try {
    await dcapi.getBalance(env.firmAccountId());
    return true;
  } catch (err) {
    if (err instanceof DcapiError && !err.isTransient) return true;
    return false;
  }
}

/** Run one ingestion cycle. */
export async function pollOnce(): Promise<PollResult> {
  await ensureCoreAccounts();
  await expireStaleVerifications();

  const bootstrapped = await bootstrapIfNeeded();
  const cursor = await prisma.ingestCursor.findUnique({ where: { id: 1 } });
  const since = cursor?.lastPostingId ?? 0n;

  const items = await fetchNewPostings(since);
  const kinds: Record<string, number> = {};
  let maxPostingId = since;

  for (const item of items) {
    const pid = BigInt(item.postingId);
    try {
      const kind = await ingestPosting(item);
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    } catch (err) {
      // Quarantine a posting that can never succeed instead of wedging the queue
      // (e.g. an out-of-band Treasury clawback classifies FIRM_OUTFLOW and overdraws
      // OPERATING - the 2026-06-28 poison incident). ONLY an OPERATING
      // InsufficientFundsError qualifies; anything else rethrows so the cursor
      // stays put and the batch retries loudly.
      if (!(err instanceof InsufficientFundsError) || err.accountType !== LedgerAccountType.OPERATING) throw err;
      console.error(`[ingest] quarantined posting ${item.postingId}: ${err.message}`);
      let recorded = false;
      try {
        await prisma.processedPosting.create({
          data: {
            postingId: pid,
            txnId: BigInt(item.txnId),
            kind: "QUARANTINED",
            amount: toMoneyString(money(item.amount)),
            initiatorUuid: item.initiatorUuid,
            ledgerTxnId: null,
          },
        });
        recorded = true;
      } catch (e2) {
        if (!isUniqueViolation(e2)) throw e2; // already quarantined concurrently
      }
      if (recorded) {
        await audit({
          actorType: "SYSTEM",
          action: "ingest.posting_quarantined",
          targetType: "posting",
          targetId: item.postingId.toString(),
          data: { amount: item.amount, txnId: item.txnId, initiatorUuid: item.initiatorUuid, error: err.message },
        });
        kinds["QUARANTINED"] = (kinds["QUARANTINED"] ?? 0) + 1;
      }
    }
    if (pid > maxPostingId) maxPostingId = pid;
  }

  // Credit any parked deposit whose payer has since linked (deposit-before-verify).
  const lateCredited = await sweepAttributableDeposits();
  if (lateCredited > 0) kinds["LATE_ATTRIBUTE"] = lateCredited;

  if (maxPostingId > since) {
    await prisma.ingestCursor.update({
      where: { id: 1 },
      data: { lastPostingId: maxPostingId, lastPolledAt: new Date() },
    });
  } else {
    await prisma.ingestCursor.update({
      where: { id: 1 },
      data: { lastPolledAt: new Date() },
    });
  }

  return {
    bootstrapped,
    processed: items.length,
    newCursor: maxPostingId === 0n ? null : maxPostingId.toString(),
    kinds,
  };
}

/**
 * On first ever run, set the cursor to the latest posting and seed OPERATING with
 * the current custodial-account balance (the firm's pre-launch capital). This
 * makes the reconciliation invariant hold from t=0 without ingesting history.
 */
async function bootstrapIfNeeded(): Promise<boolean> {
  const cursor = await prisma.ingestCursor.findUnique({ where: { id: 1 } });
  if (cursor && cursor.lastPostingId !== null) return false;

  const firmAccountId = env.firmAccountId();
  const [{ data: latest }, { data: bal }] = await Promise.all([
    dcapi.getTransactions(firmAccountId, 1, 1),
    dcapi.getBalance(firmAccountId),
  ]);
  const latestPostingId = latest.items.length ? BigInt(latest.items[0].postingId) : 0n;
  const baseline = money(bal.balance);

  await prisma.$transaction(async (tx) => {
    await ensureCoreAccountsTx(tx);
    // Seed OPERATING with the baseline (only if OPERATING is still empty).
    const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
    const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
    const operating = await tx.ledgerAccount.findUniqueOrThrow({ where: { id: operatingId }, select: { balance: true } });
    if (money(operating.balance.toString()).isZero() && baseline.gt(0)) {
      await postTransaction(
        {
          type: LedgerTxnType.SEED,
          memo: `Bootstrap: seed OPERATING with custodial baseline ${toMoneyString(baseline)}`,
          metadata: { firmAccountId, baseline: toMoneyString(baseline) },
          postings: [
            { accountId: externalId, amount: baseline.negated() },
            { accountId: operatingId, amount: baseline },
          ],
        },
        tx,
      );
    }
    await tx.ingestCursor.upsert({
      where: { id: 1 },
      update: { lastPostingId: latestPostingId, lastPolledAt: new Date() },
      create: { id: 1, lastPostingId: latestPostingId, lastPolledAt: new Date() },
    });
  });

  await audit({
    actorType: "SYSTEM",
    action: "ingest.bootstrap",
    data: { latestPostingId: latestPostingId.toString(), baseline: toMoneyString(baseline) },
  });
  return true;
}

/**
 * Credit any parked UNATTRIBUTED deposit whose payer has since linked their
 * account. This handles the common case of a player depositing BEFORE running
 * the verification micro-payment: the earlier deposit is parked, then
 * auto-credited here once their link is ACTIVE - no manual admin step. Runs
 * every poll. Idempotent via ProcessedPosting.resolvedAt; funds move from the
 * UNATTRIBUTED pool (where the original deposit landed) to the user, so it's
 * zero-sum and the pool never goes negative.
 */
export async function sweepAttributableDeposits(): Promise<number> {
  const pending = await prisma.processedPosting
    .findMany({
      where: { kind: "UNATTRIBUTED", resolvedAt: null, initiatorUuid: { not: null } },
      select: { postingId: true, amount: true, initiatorUuid: true },
      take: 200,
    })
    .catch((err: unknown) => {
      // e.g. the resolvedAt column not migrated yet during a rolling deploy.
      console.error("[ingest] late-attribute query failed (migration pending?):", err);
      return [];
    });
  let credited = 0;
  for (const p of pending) {
    if (!p.initiatorUuid) continue;
    const link = await prisma.minecraftLink.findUnique({
      where: { uuid: p.initiatorUuid },
      select: { userId: true, status: true },
    });
    if (!link || link.status !== "ACTIVE") continue; // payer still unlinked - leave it parked
    const amount = p.amount ? money(p.amount.toString()) : new Decimal(0);
    if (!amount.gt(0)) {
      await prisma.processedPosting.update({ where: { postingId: p.postingId }, data: { resolvedAt: new Date() } });
      continue;
    }
    try {
      await prisma.$transaction(async (tx) => {
        const fresh = await tx.processedPosting.findUnique({
          where: { postingId: p.postingId },
          select: { resolvedAt: true },
        });
        if (!fresh || fresh.resolvedAt) return; // already handled (idempotent)
        const unattId = await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
        const userAcct = await getUserAccountId(link.userId, tx);
        await postTransaction(
          {
            type: LedgerTxnType.DEPOSIT,
            memo: `Late-attributed deposit (posting ${p.postingId})`,
            metadata: { postingId: p.postingId.toString(), uuid: p.initiatorUuid, userId: link.userId },
            postings: [
              { accountId: unattId, amount: amount.negated() },
              { accountId: userAcct, amount },
            ],
          },
          tx,
        );
        await tx.processedPosting.update({ where: { postingId: p.postingId }, data: { resolvedAt: new Date() } });
      });
      credited++;
      await audit({
        actorType: "SYSTEM",
        action: "ingest.late_attribute",
        targetType: "posting",
        targetId: p.postingId.toString(),
        data: { uuid: p.initiatorUuid, amount: toMoneyString(amount), userId: link.userId },
      });
    } catch (err) {
      console.error(`[ingest] late-attribute failed for posting ${p.postingId}`, err);
    }
  }
  return credited;
}

async function ensureCoreAccountsTx(tx: Tx): Promise<void> {
  for (const s of Object.values(SINGLETON)) {
    await getSingletonId(s, tx);
  }
}

/** Fetch postings newer than `since`, oldest-first. */
async function fetchNewPostings(since: bigint): Promise<TransactionItem[]> {
  const firmAccountId = env.firmAccountId();
  const collected: TransactionItem[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data } = await dcapi.getTransactions(firmAccountId, page, PAGE_LIMIT);
    let reachedKnown = false;
    for (const item of data.items) {
      if (BigInt(item.postingId) <= since) {
        reachedKnown = true;
        break;
      }
      collected.push(item);
    }
    if (reachedKnown || page >= data.totalPages || data.items.length === 0) break;
  }

  return collected.reverse(); // oldest-first
}

type Plan =
  | { kind: "DEPOSIT"; userId: string; amount: Decimal }
  | { kind: "VERIFICATION"; verificationId: string; userId: string; uuid: string; playerName: string; amount: Decimal }
  | { kind: "FIRM_REVENUE"; amount: Decimal }
  | { kind: "UNATTRIBUTED"; amount: Decimal }
  | { kind: "WITHDRAWAL_CONFIRM"; withdrawalId: string }
  | { kind: "CAMPAIGN_PAYOUT_CONFIRM"; payoutId: string }
  | { kind: "FIRM_WITHDRAWAL_CONFIRM"; firmWithdrawalId: string }
  | { kind: "FIRM_PAYOUT_CONFIRM"; firmPayoutId: string }
  | { kind: "BALANCE_TAX"; amount: Decimal }
  | { kind: "FIRM_OUTFLOW"; amount: Decimal }
  | { kind: "ESTATE_SETTLEMENT_IN" }
  | { kind: "IGNORED" };

/** Process one posting: classify (with any network reads), then apply atomically. */
async function ingestPosting(item: TransactionItem): Promise<string> {
  const postingId = BigInt(item.postingId);

  const already = await prisma.processedPosting.findUnique({ where: { postingId } });
  if (already) return "DUPLICATE";

  const plan = await classify(item);

  try {
    await prisma.$transaction(async (tx) => {
      const seen = await tx.processedPosting.findUnique({ where: { postingId } });
      if (seen) return;
      const ledgerTxnId = await apply(tx, plan, item);
      await tx.processedPosting.create({
        data: {
          postingId,
          txnId: BigInt(item.txnId),
          kind: plan.kind,
          amount: toMoneyString(money(item.amount)),
          initiatorUuid: item.initiatorUuid,
          ledgerTxnId,
        },
      });
    });
  } catch (err) {
    // Unique violation = concurrent processing already handled it.
    if (isUniqueViolation(err)) return "DUPLICATE";
    console.error(`[ingest] failed to process posting ${item.postingId}`, err);
    throw err;
  }

  if (plan.kind !== "IGNORED") {
    await audit({
      actorType: "SYSTEM",
      action: `ingest.${plan.kind.toLowerCase()}`,
      targetType: "posting",
      targetId: item.postingId.toString(),
      data: { amount: item.amount, initiatorUuid: item.initiatorUuid, txnId: item.txnId },
    });
  }

  // A micro-deposit link just finalized -> publish it to GnomePay so it can be
  // reused on the other GnomeCorp sites. Fail-open + fire-and-forget (the poll
  // must never block on GnomePay).
  if (plan.kind === "VERIFICATION") {
    void publishUserLinkToGnomePay(plan.userId);
  }

  return plan.kind;
}

async function classify(item: TransactionItem): Promise<Plan> {
  const amount = money(item.amount);
  if (amount.isZero()) return { kind: "IGNORED" };

  if (amount.gt(0)) {
    // Cross-site settlement inflow (the firm-to-firm leg of an estate transfer):
    // the destination user was ALREADY credited by creditUserBalance, so this must
    // NOT be credited again. The tag is set by the sending site's firm-payout on the
    // `-out` settlement leg; it rides on the transfer memo to both sides.
    if ((item.memo ?? "").includes(ESTATE_SETTLEMENT_TAG)) {
      return { kind: "ESTATE_SETTLEMENT_IN" };
    }
    const uuid = item.initiatorUuid;
    if (uuid && !SYSTEM_UUIDS.has(uuid)) {
      const link = await prisma.minecraftLink.findUnique({ where: { uuid }, select: { userId: true, status: true } });
      if (link && link.status === "ACTIVE") {
        return { kind: "DEPOSIT", userId: link.userId, amount };
      }
      // Not linked -> maybe a verification challenge payment.
      const v = await prisma.linkVerification.findFirst({
        where: { status: "PENDING", amount: toMoneyString(amount), expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "asc" },
      });
      if (v) {
        const playerName = await resolvePlayerName(uuid);
        return { kind: "VERIFICATION", verificationId: v.id, userId: v.userId, uuid, playerName, amount };
      }
      return { kind: "UNATTRIBUTED", amount };
    }
    // System-initiated incoming = firm revenue (e.g. ChestShop sales, salary).
    return { kind: "FIRM_REVENUE", amount };
  }

  // Outgoing (amount < 0): match one of our money-out paths by Treasury txnId.
  // Each was already reserved internally + recorded its txnId, so this only
  // confirms it. ANY new outflow path must be matched here before FIRM_OUTFLOW.
  const w = await prisma.withdrawal.findFirst({
    where: { dcapiTxnId: BigInt(item.txnId) },
    select: { id: true },
  });
  if (w) return { kind: "WITHDRAWAL_CONFIRM", withdrawalId: w.id };

  const cp = await prisma.campaignPayout.findFirst({
    where: { dcapiTxnId: BigInt(item.txnId) },
    select: { id: true },
  });
  if (cp) return { kind: "CAMPAIGN_PAYOUT_CONFIRM", payoutId: cp.id };

  const fw = await prisma.firmWithdrawal.findFirst({
    where: { dcapiTxnId: BigInt(item.txnId) },
    select: { id: true },
  });
  if (fw) return { kind: "FIRM_WITHDRAWAL_CONFIRM", firmWithdrawalId: fw.id };

  const fp = await prisma.firmPayout.findFirst({
    where: { dcapiTxnId: BigInt(item.txnId) },
    select: { id: true },
  });
  if (fp) return { kind: "FIRM_PAYOUT_CONFIRM", firmPayoutId: fp.id };

  // dcapiTxnId is written back only AFTER the Treasury send returns, so a poll can see the
  // outgoing posting a second before its row records the txn id. Falling through to
  // FIRM_OUTFLOW then books the outflow twice (the reserve + the mirror) - that is what put
  // 2.74 of phantom OPERATING debit on the ledger on 2026-07-20. Every money-out path stamps
  // its record id into the transfer memo, so match on that. The amount must agree too, so a
  // memo id can never confirm a posting of the wrong size.
  for (const id of recordIdsInMemo(item.memo)) {
    const mw = await prisma.withdrawal.findUnique({ where: { id }, select: { id: true, amount: true } });
    if (mw && confirms(mw.amount, amount)) return { kind: "WITHDRAWAL_CONFIRM", withdrawalId: mw.id };

    const mcp = await prisma.campaignPayout.findUnique({ where: { id }, select: { id: true, amount: true } });
    if (mcp && confirms(mcp.amount, amount)) return { kind: "CAMPAIGN_PAYOUT_CONFIRM", payoutId: mcp.id };

    const mfw = await prisma.firmWithdrawal.findUnique({ where: { id }, select: { id: true, amount: true } });
    if (mfw && confirms(mfw.amount, amount)) return { kind: "FIRM_WITHDRAWAL_CONFIRM", firmWithdrawalId: mfw.id };

    const mfp = await prisma.firmPayout.findUnique({ where: { id }, select: { id: true, amount: true } });
    if (mfp && confirms(mfp.amount, amount)) return { kind: "FIRM_PAYOUT_CONFIRM", firmPayoutId: mfp.id };
  }

  // The recurring server balance tax (a system debit on the whole custodial balance): spread it
  // pro-rata across held funds rather than dumping it on OPERATING. Matched by memo (the firm
  // never sets this memo on its own reserves, and those are matched above anyway). Any other
  // unmatched outgoing is a manual firm spend / clawback -> FIRM_OUTFLOW.
  if ((item.memo ?? "").toLowerCase().includes(env.balanceTaxMemo())) {
    return { kind: "BALANCE_TAX", amount };
  }

  return { kind: "FIRM_OUTFLOW", amount };
}

/** cuid-shaped tokens in a Treasury memo. Every money-out memo carries its record id. */
export function recordIdsInMemo(memo: string | null): string[] {
  return memo ? (memo.match(/\bc[a-z0-9]{20,31}\b/g) ?? []) : [];
}

/** Does a reserved record of `recordAmount` account for this signed outgoing posting? */
function confirms(recordAmount: Decimal, postingAmount: Decimal): boolean {
  return money(recordAmount.toString()).eq(postingAmount.negated());
}

/** Apply a classified plan within a transaction. Returns the ledger txn id (if any). */
async function apply(tx: Tx, plan: Plan, item: TransactionItem): Promise<string | undefined> {
  const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);

  switch (plan.kind) {
    case "DEPOSIT": {
      const userAcct = await getUserAccountId(plan.userId, tx);
      const { ledgerTxnId } = await postTransaction(
        {
          type: LedgerTxnType.DEPOSIT,
          memo: `Deposit (posting ${item.postingId})`,
          metadata: { postingId: item.postingId, txnId: item.txnId },
          postings: [
            { accountId: externalId, amount: plan.amount.negated() },
            { accountId: userAcct, amount: plan.amount },
          ],
        },
        tx,
      );
      return ledgerTxnId;
    }
    case "VERIFICATION": {
      // Re-validate everything inside the tx - the paying uuid may have been
      // linked, and the challenge may have expired or been resolved, since we
      // classified this posting. NEVER blindly credit the challenge owner for a
      // payment that didn't actually finalise their link.
      const existing = await tx.minecraftLink.findUnique({
        where: { uuid: plan.uuid },
        select: { userId: true, status: true },
      });
      const v = await tx.linkVerification.findUnique({
        where: { id: plan.verificationId },
        select: { status: true, expiresAt: true, userId: true },
      });

      let creditUserId: string | null = null;
      if (existing && existing.status === "ACTIVE") {
        // The payer is already linked -> treat as a normal deposit to its owner.
        creditUserId = existing.userId;
      } else if (!existing && v && v.status === "PENDING" && v.expiresAt > new Date()) {
        // A still-valid challenge and an unlinked payer -> finalise the link and
        // credit the challenge owner.
        await finalizeLink(tx, {
          verificationId: plan.verificationId,
          userId: v.userId,
          uuid: plan.uuid,
          playerName: plan.playerName,
          postingId: BigInt(item.postingId),
        });
        creditUserId = v.userId;
      }

      // If we couldn't attribute it (stale challenge, ambiguous payer), park the
      // funds in UNATTRIBUTED for an admin to resolve rather than mis-crediting.
      const destId = creditUserId
        ? await getUserAccountId(creditUserId, tx)
        : await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
      const { ledgerTxnId } = await postTransaction(
        {
          type: LedgerTxnType.DEPOSIT,
          memo: creditUserId
            ? `Verification deposit (posting ${item.postingId})`
            : `Unattributed - stale verification (posting ${item.postingId})`,
          metadata: { postingId: item.postingId, txnId: item.txnId, verification: plan.verificationId, creditUserId },
          postings: [
            { accountId: externalId, amount: plan.amount.negated() },
            { accountId: destId, amount: plan.amount },
          ],
        },
        tx,
      );
      return ledgerTxnId;
    }
    case "FIRM_REVENUE": {
      const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
      const { ledgerTxnId } = await postTransaction(
        {
          type: LedgerTxnType.DEPOSIT,
          memo: `Firm revenue (posting ${item.postingId})`,
          metadata: { postingId: item.postingId, txnId: item.txnId, source: item.pluginSystem },
          postings: [
            { accountId: externalId, amount: plan.amount.negated() },
            { accountId: operatingId, amount: plan.amount },
          ],
        },
        tx,
      );
      return ledgerTxnId;
    }
    case "UNATTRIBUTED": {
      const unattId = await getSingletonId(SINGLETON.UNATTRIBUTED, tx);
      const { ledgerTxnId } = await postTransaction(
        {
          type: LedgerTxnType.DEPOSIT,
          memo: `Unattributed incoming (posting ${item.postingId})`,
          metadata: { postingId: item.postingId, txnId: item.txnId, initiatorUuid: item.initiatorUuid },
          postings: [
            { accountId: externalId, amount: plan.amount.negated() },
            { accountId: unattId, amount: plan.amount },
          ],
        },
        tx,
      );
      return ledgerTxnId;
    }
    case "WITHDRAWAL_CONFIRM": {
      // The funds were already reserved (USER -> EXTERNAL) when we sent the
      // transfer; just confirm the status. No new ledger movement.
      await tx.withdrawal.update({
        where: { id: plan.withdrawalId },
        data: { status: WithdrawalStatus.SENT },
      });
      return undefined;
    }
    case "CAMPAIGN_PAYOUT_CONFIRM": {
      // Creator payout: funds were already reserved (CAMPAIGN -> EXTERNAL) when
      // it sent. Confirm only - NO new ledger movement, else we'd double-debit.
      await tx.campaignPayout.update({
        where: { id: plan.payoutId },
        data: { status: WithdrawalStatus.SENT },
      });
      return undefined;
    }
    case "FIRM_WITHDRAWAL_CONFIRM": {
      // Operator firm withdrawal: funds were already reserved (FEE/OPERATING ->
      // EXTERNAL) when it sent. Confirm only - NO new ledger movement.
      await tx.firmWithdrawal.update({
        where: { id: plan.firmWithdrawalId },
        data: { status: WithdrawalStatus.SENT },
      });
      return undefined;
    }
    case "FIRM_PAYOUT_CONFIRM": {
      // Player payout to a firm: funds were already reserved (USER -> EXTERNAL)
      // when it sent, exactly like a wallet withdrawal. Confirm only - NO new
      // ledger movement, else the outflow would be double-recorded.
      await tx.firmPayout.update({
        where: { id: plan.firmPayoutId },
        data: { status: WithdrawalStatus.SENT },
      });
      return undefined;
    }
    case "BALANCE_TAX":
      // The recurring server tax on our whole custodial balance: spread it pro-rata across held
      // funds (plan.amount is the signed debit; apportion its magnitude).
      return apportionBalanceTax(tx, plan.amount.negated(), item);
    case "FIRM_OUTFLOW": {
      // An outgoing we didn't initiate (manual firm spend by the owner). Mirror it so the ledger
      // stays reconciled: OPERATING down, EXTERNAL up. allowNegative so a clawback larger than
      // OPERATING posts an honest deficit instead of throwing and wedging ingest.
      const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);
      const { ledgerTxnId } = await postTransaction(
        {
          type: LedgerTxnType.ADJUSTMENT,
          memo: `Manual firm outflow (posting ${item.postingId})`,
          metadata: { postingId: item.postingId, txnId: item.txnId },
          postings: [
            { accountId: operatingId, amount: plan.amount, allowNegative: true }, // negative
            { accountId: externalId, amount: plan.amount.negated() },
          ],
        },
        tx,
      );
      return ledgerTxnId;
    }
    case "ESTATE_SETTLEMENT_IN":
      // The user was already credited by creditUserBalance on this (destination)
      // site; the firm received the money but we post NO ledger movement here.
      // Recording the ProcessedPosting (in the caller) keeps the cursor advancing
      // and prevents any later re-credit.
      return undefined;
    case "IGNORED":
      return undefined;
  }
}

/** Account types that hold funds backed by the real firm balance (the balance-tax base). */
export const HELD_ACCOUNT_TYPES = [
  LedgerAccountType.USER,
  LedgerAccountType.CAMPAIGN,
  LedgerAccountType.OPERATING,
  LedgerAccountType.FEE,
  LedgerAccountType.UNATTRIBUTED,
];

/**
 * Build the balanced posting set for a balance-tax apportionment: each held account is debited
 * its pro-rata share (cents-exact via apportion), EXTERNAL is credited the whole tax, and any
 * residual the holders cannot bear (rounding, no/insufficient held funds, or an empty set from
 * the fan-out cap) falls on OPERATING with allowNegative so the txn always balances. Pure - no DB.
 * Postings always sum to zero. Exported for unit testing.
 */
export function buildTaxPostings(
  tax: Decimal,
  held: { id: string; balance: string }[],
  operatingId: string,
  externalId: string,
): { accountId: string; amount: Decimal; allowNegative?: boolean }[] {
  const shares = apportion(tax, held.map((a) => ({ id: a.id, weight: a.balance })));
  const postings: { accountId: string; amount: Decimal; allowNegative?: boolean }[] = [];
  let allocated = new Decimal(0);
  for (const s of shares) {
    postings.push({ accountId: s.id, amount: money(s.share).negated() });
    allocated = allocated.plus(money(s.share));
  }
  // Residual no holder could bear -> OPERATING, allowed to go negative (an honest firm deficit,
  // surfaced by the reconcile/worker alert).
  const residual = tax.minus(allocated);
  if (residual.gt(0)) {
    postings.push({ accountId: operatingId, amount: residual.negated(), allowNegative: true });
  }
  postings.push({ accountId: externalId, amount: tax });
  return postings;
}

/**
 * Apportion the recurring server balance tax across the funds held at tax time, pro-rata by
 * balance, so each held dollar bears the same effective rate and the firm never eats a tax on
 * money it merely custodies (nor does one holder subsidize another). Posts one LedgerTxnType.TAX.
 * Authorized by ToS s4 (src/lib/legal-content.ts).
 */
async function apportionBalanceTax(tx: Tx, tax: Decimal, item: TransactionItem): Promise<string> {
  const externalId = await getSingletonId(SINGLETON.EXTERNAL, tx);
  const operatingId = await getSingletonId(SINGLETON.OPERATING, tx);

  // Bound the fan-out: a tax touching every wallet would be an enormous transaction. Near zero at
  // steady state (custody is minimized). If ever exceeded, OPERATING bears the whole tax + a flag.
  const MAX_HELD = 1000;
  const held = await tx.ledgerAccount.findMany({
    where: { type: { in: HELD_ACCOUNT_TYPES }, balance: { gt: 0 } },
    select: { id: true, balance: true },
    orderBy: { balance: "desc" },
    take: MAX_HELD + 1, // one over, so we can detect (and safely fall back on) an overflow
  });
  const capped = held.length > MAX_HELD;
  if (capped) console.warn(`[ingest] balance tax across ${held.length} held accounts exceeds cap ${MAX_HELD}; charging OPERATING`);

  const postings = buildTaxPostings(
    tax,
    capped ? [] : held.map((a) => ({ id: a.id, balance: a.balance.toString() })),
    operatingId,
    externalId,
  );

  const { ledgerTxnId } = await postTransaction(
    {
      type: LedgerTxnType.TAX,
      memo: `Balance tax apportioned across held funds (posting ${item.postingId})`,
      metadata: {
        postingId: item.postingId,
        txnId: item.txnId,
        tax: toMoneyString(tax),
        holders: postings.length - 1,
        capped,
      },
      postings,
    },
    tx,
  );
  return ledgerTxnId;
}

async function resolvePlayerName(uuid: string): Promise<string> {
  try {
    const { data } = await dcapi.getAccountByPlayer({ uuid });
    return data.playerName?.trim() || uuid.slice(0, 8);
  } catch {
    return uuid.slice(0, 8);
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2002"
  );
}
