import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { LedgerAccountType, LedgerTxnType } from "@/generated/prisma/enums";
import { Decimal, money } from "@/lib/money";
import {
  createLedgerEngine,
  LedgerError,
  InsufficientFundsError,
  type PostingInput,
  type PostTxnInput as CorePostTxnInput,
} from "@gnomecorp/payments-core";

/**
 * Double-entry ledger for GnomeStack. The posting ALGORITHM (deterministic FOR
 * UPDATE lock order, delta aggregation, negative-balance guard, balance math)
 * lives in @gnomecorp/payments-core; this file supplies the real-Prisma-typed
 * adapter + the site's account model (PUBLICATION escrow accounts). Custody +
 * schema stay per-site.
 *
 * Invariants: postings sum to zero; balances cached + updated in the same tx as
 * the postings after locking FOR UPDATE; only EXTERNAL may go negative.
 */

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export { LedgerError, InsufficientFundsError };
export type { PostingInput };
export type PostTxnInput = CorePostTxnInput<LedgerTxnType, Prisma.InputJsonValue>;

/** Stable keys for the singleton (non-user) accounts. */
export const SINGLETON = {
  FEE: { key: "FEE", type: LedgerAccountType.FEE },
  OPERATING: { key: "OPERATING", type: LedgerAccountType.OPERATING },
  EXTERNAL: { key: "EXTERNAL", type: LedgerAccountType.EXTERNAL },
  UNATTRIBUTED: { key: "UNATTRIBUTED", type: LedgerAccountType.UNATTRIBUTED },
} as const;

/** Ensure the four singleton accounts exist. Idempotent. */
export async function ensureCoreAccounts(): Promise<void> {
  for (const { key, type } of Object.values(SINGLETON)) {
    await prisma.ledgerAccount.upsert({
      where: { key },
      update: {},
      create: { key, type },
    });
  }
}

/** Get (or lazily create) a user's wallet ledger account id. */
export async function getUserAccountId(userId: string, tx: Tx | typeof prisma = prisma): Promise<string> {
  const existing = await tx.ledgerAccount.findUnique({ where: { userId }, select: { id: true } });
  if (existing) return existing.id;
  const created = await tx.ledgerAccount.create({
    data: { userId, type: LedgerAccountType.USER },
    select: { id: true },
  });
  return created.id;
}

/** Get (or lazily create) a publication's earnings-escrow ledger account id (key `PUBLICATION:<id>`). */
export async function getPublicationAccountId(
  publicationId: string,
  tx: Tx | typeof prisma = prisma,
): Promise<string> {
  const key = `PUBLICATION:${publicationId}`;
  const acct = await tx.ledgerAccount.upsert({
    where: { key },
    update: {},
    create: { key, type: LedgerAccountType.PUBLICATION },
    select: { id: true },
  });
  return acct.id;
}

/**
 * Get (or lazily create) a publication MEMBER's escrow sub-account
 * (key `PUBLICATION:<publicationId>:<userId>`). Same `PUBLICATION` type as the
 * founder's base account, so reconcile/treasury (which group by account type)
 * include member shares automatically.
 */
export async function getPublicationMemberAccountId(
  publicationId: string,
  userId: string,
  tx: Tx | typeof prisma = prisma,
): Promise<string> {
  const key = `PUBLICATION:${publicationId}:${userId}`;
  const acct = await tx.ledgerAccount.upsert({
    where: { key },
    update: {},
    create: { key, type: LedgerAccountType.PUBLICATION },
    select: { id: true },
  });
  return acct.id;
}

export async function getSingletonId(
  s: { key: string; type: LedgerAccountType },
  tx: Tx | typeof prisma = prisma,
): Promise<string> {
  const acct = await tx.ledgerAccount.upsert({
    where: { key: s.key },
    update: {},
    create: { key: s.key, type: s.type },
    select: { id: true },
  });
  return acct.id;
}

export async function getBalance(accountId: string): Promise<Decimal> {
  const acct = await prisma.ledgerAccount.findUniqueOrThrow({
    where: { id: accountId },
    select: { balance: true },
  });
  return money(acct.balance.toString());
}

export async function getUserBalance(userId: string): Promise<Decimal> {
  const acct = await prisma.ledgerAccount.findUnique({
    where: { userId },
    select: { balance: true },
  });
  return acct ? money(acct.balance.toString()) : new Decimal(0);
}

// The shared engine, bound to GnomeStack's Prisma client + enums. GnomeStack does
// NOT denormalize createdAt onto postings, so createPostings omits it.
const engine = createLedgerEngine<Tx, LedgerTxnType, Prisma.InputJsonValue>({
  negativeAllowed: new Set<string>([LedgerAccountType.EXTERNAL]),
  adapter: {
    runInTransaction: (fn, existingTx) => (existingTx ? fn(existingTx) : prisma.$transaction(fn)),
    lockAccounts: async (tx, ids) => {
      await tx.$queryRaw`SELECT id FROM "LedgerAccount" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    },
    fetchAccounts: (tx, ids) =>
      tx.ledgerAccount.findMany({ where: { id: { in: ids } }, select: { id: true, type: true, balance: true } }),
    createTxn: (tx, data) => tx.ledgerTxn.create({ data, select: { id: true, createdAt: true } }),
    updateBalance: async (tx, id, balance) => {
      await tx.ledgerAccount.update({ where: { id }, data: { balance } });
    },
    afterAccountUpdate: async (tx, u) => {
      // Maintain the USER-wallet hold clock (drives sweepExpiredWallets). Stamp when funds first
      // arrive (age from first inflow; never reset by later deposits/spends), clear when the wallet
      // drains to zero. Conditional writes keep it self-healing without a prior read.
      if (u.type !== LedgerAccountType.USER) return;
      if (money(u.newBalance).lte(0)) {
        await tx.ledgerAccount.updateMany({ where: { id: u.accountId, fundsHeldSince: { not: null } }, data: { fundsHeldSince: null } });
      } else {
        await tx.ledgerAccount.updateMany({ where: { id: u.accountId, fundsHeldSince: null }, data: { fundsHeldSince: u.txnAt } });
      }
    },
    createPostings: async (tx, rows) => {
      await tx.ledgerPosting.createMany({
        data: rows.map((r) => ({
          txnId: r.txnId,
          accountId: r.accountId,
          amount: r.amount,
          balanceAfter: r.balanceAfter,
        })),
      });
    },
  },
});

/**
 * Post a balanced transaction. If `existingTx` is supplied, runs within that
 * interactive transaction (so callers can compose extra writes atomically);
 * otherwise it opens its own.
 */
export const postTransaction = engine.postTransaction;
