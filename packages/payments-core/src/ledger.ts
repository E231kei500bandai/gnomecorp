import { Decimal, money, toMoneyString, type MoneyInput } from "@gnomecorp/money";

/**
 * Double-entry ledger posting engine, shared across the estate.
 *
 * The engine owns the ALGORITHM (deterministic FOR UPDATE lock order, per-account
 * delta aggregation, the negative-balance guard, balance math, posting rows). Each
 * app supplies a thin, real-Prisma-typed `LedgerAdapter` for the actual DB calls,
 * so this package NEVER imports `@/generated/prisma`. TX/TType/TMeta are the app's
 * transaction-client / LedgerTxnType / metadata types, threaded through as generics
 * - that keeps the adapters fully type-safe against each app's own Prisma client
 * while the divergent enums (PUBLICATION vs CAMPAIGN) never reach this file.
 *
 * Invariants (preserved byte-for-byte from the original per-app implementations):
 *  - every txn has >= 2 postings and they sum to exactly zero;
 *  - involved rows are locked FOR UPDATE in a deterministic (sorted) order;
 *  - balances are cached and updated in the SAME tx as the postings;
 *  - only `negativeAllowed` account types may hold a negative balance.
 */

export interface PostingInput {
  accountId: string;
  amount: MoneyInput; // signed: credit (+) / debit (-)
  /**
   * Exempt THIS account from the non-negative guard for this txn, so an externally-imposed
   * debit can post an honest deficit instead of throwing and wedging the caller (the balance-tax
   * residual and the FIRM_OUTFLOW mirror onto OPERATING). Orthogonal to the type-based
   * `negativeAllowed` set. Never set it on a USER/CAMPAIGN/PUBLICATION claim account.
   */
  allowNegative?: boolean;
}

export interface PostTxnInput<TType, TMeta> {
  type: TType;
  memo?: string;
  metadata?: TMeta;
  postings: PostingInput[];
}

/** Minimal shape of a locked LedgerAccount row the engine reads. */
export interface LedgerAccountRow {
  id: string;
  /** Account type; an enum in each app, read here as its string wire value. */
  type: string;
  /** Prisma.Decimal or any value with a canonical `toString()`. */
  balance: { toString(): string };
}

/**
 * One LedgerPosting row the engine hands to the adapter to persist. `createdAt` is
 * always supplied (the txn instant); an app that denormalizes it onto postings
 * writes it, an app that does not simply omits it from its createMany.
 */
export interface PostingRow {
  txnId: string;
  accountId: string;
  amount: string;
  balanceAfter: string;
  createdAt: Date;
}

/**
 * Context the engine passes to the optional `afterAccountUpdate` hook after each account's
 * balance is written: the pre/post balances (canonical money strings) and the txn instant.
 */
export interface AccountUpdate {
  accountId: string;
  type: string;
  oldBalance: string;
  newBalance: string;
  txnAt: Date;
}

/** The app-provided, real-Prisma-typed bindings the engine orchestrates. */
export interface LedgerAdapter<TX, TType, TMeta> {
  /** Run `fn` inside `existingTx` if given, else open a new interactive transaction. */
  runInTransaction<T>(fn: (tx: TX) => Promise<T>, existingTx?: TX): Promise<T>;
  /** Lock the given account ids FOR UPDATE. `sortedIds` is pre-sorted for deadlock-freedom. */
  lockAccounts(tx: TX, sortedIds: string[]): Promise<void>;
  fetchAccounts(tx: TX, ids: string[]): Promise<LedgerAccountRow[]>;
  createTxn(tx: TX, data: { type: TType; memo?: string; metadata?: TMeta }): Promise<{ id: string; createdAt: Date }>;
  updateBalance(tx: TX, accountId: string, balance: string): Promise<void>;
  createPostings(tx: TX, rows: PostingRow[]): Promise<void>;
  /**
   * Optional: invoked once per touched account right after its balance is written, inside the
   * same txn. Lets an app maintain a derived per-account column (e.g. a wallet hold-clock) that
   * depends on the zero-crossing and the txn instant, without the engine knowing the column.
   */
  afterAccountUpdate?(tx: TX, update: AccountUpdate): Promise<void>;
}

export interface LedgerEngineConfig<TX, TType, TMeta> {
  adapter: LedgerAdapter<TX, TType, TMeta>;
  /** Account TYPES permitted to hold a negative balance (typically just EXTERNAL). */
  negativeAllowed: ReadonlySet<string>;
}

export class LedgerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerError";
  }
}

export class InsufficientFundsError extends LedgerError {
  constructor(
    readonly accountId: string,
    readonly accountType: string,
  ) {
    super(`Insufficient funds in ${accountType} account ${accountId}.`);
    this.name = "InsufficientFundsError";
  }
}

export interface LedgerEngine<TX, TType, TMeta> {
  postTransaction(input: PostTxnInput<TType, TMeta>, existingTx?: TX): Promise<{ ledgerTxnId: string }>;
}

/** Build the double-entry posting engine bound to one app's adapter. */
export function createLedgerEngine<TX, TType, TMeta>(
  config: LedgerEngineConfig<TX, TType, TMeta>,
): LedgerEngine<TX, TType, TMeta> {
  const { adapter, negativeAllowed } = config;

  async function postTransaction(
    input: PostTxnInput<TType, TMeta>,
    existingTx?: TX,
  ): Promise<{ ledgerTxnId: string }> {
    if (input.postings.length < 2) {
      throw new LedgerError("A transaction needs at least two postings.");
    }
    const total = input.postings.reduce<Decimal>((acc, p) => acc.plus(money(p.amount)), new Decimal(0));
    if (!total.isZero()) {
      throw new LedgerError(`Postings do not balance (sum = ${total.toString()}).`);
    }

    const run = async (tx: TX): Promise<{ ledgerTxnId: string }> => {
      const ids = [...new Set(input.postings.map((p) => p.accountId))].sort();

      // Lock the involved rows in a deterministic order to avoid deadlocks.
      await adapter.lockAccounts(tx, ids);

      const accounts = await adapter.fetchAccounts(tx, ids);
      const byId = new Map(accounts.map((a) => [a.id, a]));

      const ledgerTxn = await adapter.createTxn(tx, {
        type: input.type,
        memo: input.memo,
        metadata: input.metadata,
      });

      // Aggregate deltas per account (a txn could post to one account twice).
      const deltas = new Map<string, Decimal>();
      for (const p of input.postings) {
        deltas.set(p.accountId, (deltas.get(p.accountId) ?? new Decimal(0)).plus(money(p.amount)));
      }

      // Accounts a posting explicitly allows to go negative for this txn (deficit-bearing).
      // Flag ORs across postings: an account is exempt if ANY posting to it set allowNegative.
      const allowNeg = new Set<string>();
      for (const p of input.postings) {
        if (p.allowNegative) allowNeg.add(p.accountId);
      }

      for (const p of input.postings) {
        const acct = byId.get(p.accountId);
        if (!acct) throw new LedgerError(`Ledger account ${p.accountId} not found.`);
      }

      for (const [accountId, delta] of deltas) {
        const acct = byId.get(accountId)!;
        const oldBalance = money(acct.balance.toString());
        const newBalance = oldBalance.plus(delta);
        if (newBalance.isNegative() && !negativeAllowed.has(acct.type) && !allowNeg.has(accountId)) {
          throw new InsufficientFundsError(accountId, acct.type);
        }
        await adapter.updateBalance(tx, accountId, toMoneyString(newBalance));
        if (adapter.afterAccountUpdate) {
          await adapter.afterAccountUpdate(tx, {
            accountId,
            type: acct.type,
            oldBalance: toMoneyString(oldBalance),
            newBalance: toMoneyString(newBalance),
            txnAt: ledgerTxn.createdAt,
          });
        }
      }

      // Record one posting row per input posting, with the resulting account balance.
      const finalBalances = new Map<string, Decimal>();
      for (const [accountId, delta] of deltas) {
        finalBalances.set(accountId, money(byId.get(accountId)!.balance.toString()).plus(delta));
      }
      await adapter.createPostings(
        tx,
        input.postings.map((p) => ({
          txnId: ledgerTxn.id,
          accountId: p.accountId,
          amount: toMoneyString(money(p.amount)),
          balanceAfter: toMoneyString(finalBalances.get(p.accountId)!),
          createdAt: ledgerTxn.createdAt,
        })),
      );

      return { ledgerTxnId: ledgerTxn.id };
    };

    return adapter.runInTransaction(run, existingTx);
  }

  return { postTransaction };
}
