import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { Decimal, money } from "@/lib/money";
import { fromDb } from "./money";
import type { TransactionItem } from "@/lib/dcapi/types";
import { dcapi } from "@/lib/dcapi/client";
import { Prisma } from "@/generated/prisma/client";
import { finalizeFirstPartyLink } from "@/lib/unify";
import { notifyIngestQuarantined, notifyUnmatchedDeposits } from "./discord";
import { isBalanceTaxMemo, applyBalanceTax } from "./balance-tax";

/**
 * Advertiser funding + first-party link ingest. Players pay the isolated GnomeBeacon
 * account in-game; this polls its incremental feed and, for each POSITIVE credit,
 * matches the sender's attested initiator UUID to a canonical Identity:
 *   - already linked -> credit that identity's ad account (ad funding);
 *   - not linked, but the exact amount matches an OPEN LinkChallenge -> finalize the
 *     first-party Minecraft link and credit the micro-deposit as the linker's ad credit;
 *   - otherwise -> park in the admin unmatched-deposit queue.
 * Idempotent per posting id (a crash mid-page can't double-credit or double-link).
 */

const CURSOR_ID = "singleton";
const PAGE_LIMIT = 200;

// System/plugin actors that must never satisfy a link challenge: they are not real
// players (no canonical Identity), so an amount match would mis-link. Round challenge
// amounts are already excluded, so this is belt-and-suspenders.
const SYSTEM_UUIDS = new Set([
  "00000000-0000-0000-0000-000000000001", // Treasury system actor
  "c5b0ffff-ffff-fffe-ffff-fffffffffffe", // ChestShop
]);

export interface IngestResult {
  credited: number;
  linked: number;
  unmatched: number;
  quarantined: number;
  scanned: number;
}

export async function ingestDeposits(): Promise<IngestResult> {
  const result: IngestResult = { credited: 0, linked: 0, unmatched: 0, quarantined: 0, scanned: 0 };
  if (!env.adsEnabled()) return result;

  // Deposits land in the isolated GnomeBeacon account, read with its own token.
  // Unconfigured (id 0 / no token) => ingest is off (prevents the shared-account sweep
  // a misconfigured deposit source would cause).
  const account = env.adsDepositAccountId();
  const token = env.adsDcapiToken();
  if (!account || account <= 0 || !token) return result;

  const cursor = await prisma.adDepositCursor.upsert({
    where: { id: CURSOR_ID },
    create: { id: CURSOR_ID },
    update: {},
  });
  let since = Number(cursor.lastTxnId);

  for (let guard = 0; guard < 50; guard++) {
    const { data } = await dcapi.getAccountFeed(account, since, PAGE_LIMIT, token);
    for (const item of data.items) {
      result.scanned++;
      let outcome: Outcome;
      try {
        outcome = await processItem(item);
      } catch (e) {
        // A transient failure (connection, pool, lock/transaction timeout, network)
        // would succeed on the next poll: rethrow so the page aborts and the cursor
        // holds. Only deterministic failures are parked.
        if (isTransientError(e)) throw e;
        outcome = await quarantine(item, e);
      }
      if (outcome === "credited") result.credited++;
      else if (outcome === "linked") result.linked++;
      else if (outcome === "unmatched") result.unmatched++;
      else if (outcome === "quarantined") result.quarantined++;
    }
    // An empty/caught-up feed returns nextCursor null; advance only on a real value.
    if (typeof data.nextCursor === "number") {
      since = data.nextCursor;
      await prisma.adDepositCursor.update({ where: { id: CURSOR_ID }, data: { lastTxnId: BigInt(since) } });
    }
    if (!data.hasMore) break;
  }
  if (result.unmatched > 0) await notifyUnmatchedDeposits(result.unmatched);
  return result;
}

type Outcome = "credited" | "linked" | "unmatched" | "quarantined" | "skipped";

/**
 * Errors a retry can clear, so quarantining them would strand a real deposit: Prisma
 * connection errors (P1xxx, initialization), pool/interactive-transaction timeouts
 * (P2024/P2028), retryable write conflicts (P2034), and fetch/network failures.
 */
function isTransientError(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    return e.code.startsWith("P1") || e.code === "P2024" || e.code === "P2028" || e.code === "P2034";
  }
  if (e instanceof Prisma.PrismaClientInitializationError) return true;
  if (e instanceof TypeError) return true; // fetch failures surface as TypeError
  const msg = e instanceof Error ? e.message : String(e);
  return /timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket/i.test(msg);
}

/**
 * Park a posting that failed to apply so the page (and cursor) can advance past it
 * instead of wedging ingest forever, mirroring the stack/fundme deposit quarantine
 * (9c6a156 / ea3d72d). The raw posting is kept for replay once the cause is fixed;
 * the money stays uncredited in the float until an admin resolves the row. If the
 * quarantine INSERT itself fails (e.g. the same DB outage that broke processItem)
 * the error propagates, the page aborts, and the cursor stays put, so a transient
 * outage retries rather than quarantining the whole feed.
 */
async function quarantine(item: TransactionItem, err: unknown): Promise<Outcome> {
  const postingId = String(item.postingId);
  const error = String(err instanceof Error ? err.message : err).slice(0, 500);
  let created = false;
  try {
    await prisma.adIngestQuarantine.create({
      data: { postingId, payload: item as unknown as Prisma.InputJsonValue, error },
    });
    created = true;
  } catch (e) {
    if (!isUniqueViolation(e)) throw e; // already quarantined on an earlier pass
  }
  console.error(`[ads:ingest] quarantined posting ${postingId}: ${error}`);
  if (created) await notifyIngestQuarantined(postingId, error);
  return "quarantined";
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

export type ReplayResult =
  | { ok: true; outcome: Outcome; postingId: string }
  | { ok: false; error: string };

/**
 * Admin replay: re-run a quarantined posting's stored payload through the same
 * processItem path the live feed uses (idempotent per posting id, so a posting that
 * partially applied before quarantining lands as a benign skip). Success resolves
 * the row; failure returns the error and leaves it quarantined for another attempt.
 */
export async function replayQuarantinedPosting(quarantineId: string, actor: string): Promise<ReplayResult> {
  const row = await prisma.adIngestQuarantine.findUnique({ where: { id: quarantineId } });
  if (!row) return { ok: false, error: "Quarantine row not found." };
  if (row.resolvedAt) return { ok: false, error: "Already resolved." };

  let outcome: Outcome;
  try {
    outcome = await processItem(row.payload as unknown as TransactionItem);
  } catch (e) {
    return { ok: false, error: String(e instanceof Error ? e.message : e).slice(0, 500) };
  }

  await prisma.adIngestQuarantine.updateMany({
    where: { id: quarantineId, resolvedAt: null },
    data: { resolvedAt: new Date(), resolvedBy: actor, note: `replayed: ${outcome}` },
  });
  return { ok: true, outcome, postingId: row.postingId };
}

/**
 * A transaction error is a BENIGN duplicate only if it is a unique violation AND the
 * posting is already recorded processed. Anything else (a transient DB error, or a
 * uniqueness clash whose tx rolled back) must propagate so ingestDeposits aborts the
 * page and retries it BEFORE advancing the cursor, rather than silently dropping the
 * deposit (which would strand real money in the float credited to nobody).
 */
async function isBenignDup(e: unknown, postingId: bigint): Promise<boolean> {
  if (!isUniqueViolation(e)) return false;
  return !!(await prisma.adProcessedPosting.findUnique({ where: { postingId } }));
}

async function processItem(item: TransactionItem): Promise<Outcome> {
  const postingId = BigInt(item.postingId);
  if (await prisma.adProcessedPosting.findUnique({ where: { postingId } })) return "skipped";

  const amount = money(item.amount);
  // Only positive credits are deposits; debits are our own outgoing payouts/withdrawals - EXCEPT
  // the recurring server balance tax, which we apportion pro-rata across the held float instead of
  // letting it silently shrink surplus (and risk a false-insolvency alert).
  if (amount.lte(0)) {
    if (isBalanceTaxMemo(item.memo)) {
      await applyBalanceTax(item, amount.negated());
      return "skipped";
    }
    await prisma.adProcessedPosting.create({ data: { postingId } }).catch(() => {});
    return "skipped";
  }

  const uuid = item.initiatorUuid;
  const identity = uuid ? await prisma.identity.findUnique({ where: { mcUuid: uuid } }) : null;

  // An already-linked player's deposit is ad funding.
  if (identity) return creditAdAccount(identity.id, amount, postingId);

  // Not linked yet: this may be a first-party link micro-deposit. Match an OPEN,
  // non-expired challenge by the EXACT amount (never from a system actor).
  if (uuid && !SYSTEM_UUIDS.has(uuid)) {
    const candidate = await prisma.linkChallenge.findFirst({
      where: { status: "OPEN", expiresAt: { gt: new Date() }, amount: amount.toFixed(2) },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (candidate) return finalizeAndCredit(candidate.id, uuid, amount, item, postingId);
  }

  return (await parkUnmatched(item, amount, postingId)) ? "unmatched" : "skipped";
}

/** Credit a deposit to an already-linked identity's ad account. */
async function creditAdAccount(identityId: string, amount: Decimal, postingId: bigint): Promise<Outcome> {
  try {
    await prisma.$transaction(async (tx) => {
      const acct = await tx.adAccount.upsert({ where: { identityId }, create: { identityId }, update: {} });
      const newBal = fromDb(acct.balance).plus(amount);
      await tx.adAccount.update({ where: { id: acct.id }, data: { balance: newBal.toFixed(2) } });
      await tx.adLedgerEntry.create({
        data: { accountId: acct.id, kind: "DEPOSIT", amount: amount.toFixed(2), balanceAfter: newBal.toFixed(2), ref: `posting:${postingId}` },
      });
      await tx.adProcessedPosting.create({ data: { postingId } });
    });
    return "credited";
  } catch (e) {
    if (await isBenignDup(e, postingId)) return "skipped";
    throw e;
  }
}

/**
 * Finalize a first-party link matched to `challengeId` by the attested payer `uuid`,
 * and credit the micro-deposit as the newly-linked identity's ad credit. All in one
 * transaction with the ProcessedPosting write, so link + credit + dedup commit atomically.
 * Re-reads the challenge inside the tx to defeat the select -> finalize race.
 */
async function finalizeAndCredit(
  challengeId: string,
  uuid: string,
  amount: Decimal,
  item: TransactionItem,
  postingId: bigint,
): Promise<Outcome> {
  // Best-effort name for the link record (finalize falls back to a uuid stub).
  let mcName: string | null = null;
  try {
    const { data } = await dcapi.getAccountByPlayer({ uuid });
    mcName = data.playerName;
  } catch {
    /* name unresolved; finalize stubs it */
  }

  let outcome: Outcome = "skipped";
  try {
    await prisma.$transaction(async (tx) => {
      const ch = await tx.linkChallenge.findFirst({
        where: { id: challengeId, status: "OPEN", expiresAt: { gt: new Date() } },
      });
      if (!ch) {
        // Raced away (expired/cancelled/already matched): the money is real, park for admin.
        await tx.adUnmatchedDeposit.create({ data: unmatchedData(item, amount, postingId) });
        await tx.adProcessedPosting.create({ data: { postingId } });
        outcome = "unmatched";
        return;
      }
      const fin = await finalizeFirstPartyLink(tx, { discordId: ch.discordId, mcUuid: uuid, mcName });
      if (fin.linked) {
        const acct = await tx.adAccount.upsert({ where: { identityId: fin.identityId }, create: { identityId: fin.identityId }, update: {} });
        const newBal = fromDb(acct.balance).plus(amount);
        await tx.adAccount.update({ where: { id: acct.id }, data: { balance: newBal.toFixed(2) } });
        await tx.adLedgerEntry.create({
          data: { accountId: acct.id, kind: "DEPOSIT", amount: amount.toFixed(2), balanceAfter: newBal.toFixed(2), ref: `posting:${postingId}` },
        });
        await tx.linkChallenge.update({
          where: { id: ch.id },
          data: {
            status: "MATCHED",
            resolvedMcUuid: uuid,
            resolvedMcName: fin.mcName,
            txnId: BigInt(item.txnId),
            postingId,
            settledAt: new Date(item.settledAt),
          },
        });
        await tx.adProcessedPosting.create({ data: { postingId } });
        outcome = "linked";
      } else {
        // Ownership conflict (flagged for admin inside finalize): park the money.
        await tx.adUnmatchedDeposit.create({ data: unmatchedData(item, amount, postingId) });
        await tx.adProcessedPosting.create({ data: { postingId } });
        outcome = "unmatched";
      }
    });
  } catch (e) {
    if (await isBenignDup(e, postingId)) return "skipped";
    throw e;
  }
  return outcome;
}

function unmatchedData(item: TransactionItem, amount: Decimal, postingId: bigint) {
  return {
    postingId,
    txnId: BigInt(item.txnId),
    amount: amount.toFixed(2),
    initiatorUuid: item.initiatorUuid,
    memo: item.memo,
    settledAt: new Date(item.settledAt),
  };
}

/** Returns true when a NEW unmatched row was parked (false on a benign replay). */
async function parkUnmatched(item: TransactionItem, amount: Decimal, postingId: bigint): Promise<boolean> {
  try {
    await prisma.$transaction([
      prisma.adProcessedPosting.create({ data: { postingId } }),
      prisma.adUnmatchedDeposit.create({ data: unmatchedData(item, amount, postingId) }),
    ]);
    return true;
  } catch (e) {
    if (!(await isBenignDup(e, postingId))) throw e;
    return false;
  }
}
