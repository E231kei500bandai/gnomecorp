import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { cell, toCsv } from "@/lib/reports";
import { reconcile } from "@/lib/reconcile";
import { type Period, asOfLabel, monthKey, monthPeriod } from "@/lib/period";

/**
 * Period-scoped financial reporting engine for the GnomeFundMe custodial
 * non-profit. Every historical statement is reconstructed from the append-only
 * double-entry ledger with NO live Treasury call, and is self-proving:
 *
 *   Sum(all account balances incl EXTERNAL) == 0  at every instant (double entry)
 *   => -EXTERNAL == USER + CAMPAIGN + FEE + OPERATING + UNATTRIBUTED
 *
 * so booked custodial cash (-EXTERNAL) always equals the claims against it, and
 * the balance sheet balances by construction. Only the "current" reconciliation
 * memo calls the live DCAPI (best-effort). See docs on each statement below.
 *
 * Policy (do not regress): no fee, no profit/revenue line, contributions and
 * deposits are custodial pass-through (not the entity's income), unattributed
 * sweeps into OPERATING are float. Firm revenue (system deposits crediting
 * OPERATING) is expected to be $0 and is surfaced as a flagged line if not.
 * Money-out is reported on a CASH basis (status=SENT), matching the Treasury
 * dashboard; the cash-flow statement bridges cash-basis settlement to the booked
 * ledger position via an explicit timing line.
 */

const ACCOUNT_TYPES = ["USER", "CAMPAIGN", "FEE", "OPERATING", "EXTERNAL", "UNATTRIBUTED"] as const;
type AcctType = (typeof ACCOUNT_TYPES)[number];
export type TypeBalances = Record<AcctType, Decimal>;

function zeroBalances(): TypeBalances {
  return { USER: money(0), CAMPAIGN: money(0), FEE: money(0), OPERATING: money(0), EXTERNAL: money(0), UNATTRIBUTED: money(0) };
}

/**
 * Per-account-type balances AS OF a point in time.
 *  - `before === null` -> current balances (the cached LedgerAccount.balance,
 *    which equals the ledger sum and what reconcile() reads).
 *  - otherwise reconstruct: for each account take the balanceAfter of its latest
 *    posting with createdAt < `before`, deterministically tie-broken by seq, then
 *    roll up by account type. Accounts with no prior posting read 0 (LEFT JOIN).
 * `before` is the EXCLUSIVE upper bound (a period's `end`), so "as of period-end"
 * includes the whole period and nothing after it.
 */
export async function balancesAsOf(before: Date | null): Promise<TypeBalances> {
  const out = zeroBalances();
  if (before === null) {
    const g = await prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } });
    for (const r of g) out[r.type as AcctType] = money((r._sum.balance ?? 0).toString());
    return out;
  }
  const rows = await prisma.$queryRaw<{ type: string; total: string }[]>(Prisma.sql`
    SELECT la.type::text AS type, COALESCE(SUM(b.bal), 0)::text AS total
    FROM "LedgerAccount" la
    LEFT JOIN LATERAL (
      SELECT p."balanceAfter" AS bal
      FROM "LedgerPosting" p
      WHERE p."accountId" = la.id AND p."createdAt" < ${before}
      ORDER BY p."createdAt" DESC, p."seq" DESC
      LIMIT 1
    ) b ON true
    GROUP BY la.type
  `);
  for (const r of rows) out[r.type as AcctType] = money(r.total);
  return out;
}

/**
 * Opening balances for a period whose lower bound is `start`. A null `start`
 * means "from inception" (the `all` period), so the opening state is empty (0) -
 * NOT balancesAsOf(null), which is the current position. Closing balances always
 * use balancesAsOf(period.end) directly (end === null correctly reads "now").
 */
async function openingBalances(start: Date | null): Promise<TypeBalances> {
  return start === null ? zeroBalances() : balancesAsOf(start);
}

// ---- Period flows (signed posting sums + ADJUSTMENT classifier) -------------

interface Flows {
  // EXTERNAL cash movement over the period, by category (partitions Σ EXTERNAL).
  ext: {
    deposits: Decimal; // real cash in (DEPOSIT)
    seed: Decimal; // custodial baseline established at inception (SEED)
    directContributions: Decimal; // contributions funded straight from Treasury (CONTRIBUTION touching EXTERNAL)
    payouts: Decimal; // creator payouts reserved (PAYOUT)
    withdrawals: Decimal; // wallet/firm withdrawals + firm payouts reserved (WITHDRAWAL)
    refundReversals: Decimal; // never-sent reserves returned (ADJUSTMENT, EXTERNAL debit)
    manualOutflows: Decimal; // owner manual firm spend mirrored (ADJUSTMENT, EXTERNAL credit)
    other: Decimal; // residual - EXTERNAL movement from an unmapped txn type (expect 0)
    delta: Decimal; // Σ signed EXTERNAL postings; cash delta == -delta
  };
  deposits: { toWallets: Decimal; toUnattributed: Decimal; toFirmRevenue: Decimal };
  contributionsToEscrow: Decimal;
  // OPERATING+FEE (net-asset) movement decomposition (sums to Δ net assets).
  netAssets: {
    seedBaseline: Decimal;
    feeRevenue: Decimal; // historical 2% platform fee (CONTRIBUTION -> FEE), pre-abolition
    firmRevenue: Decimal; // expected 0 - flagged if not
    capitalContributions: Decimal; // sweeps + owner injections
    refundReversals: Decimal; // reversed firm draws
    firmDraws: Decimal; // firm withdrawals of FEE/OPERATING (negative)
    manualDistributions: Decimal; // manual firm outflows (negative)
    unclassified: Decimal; // residual (expect 0)
  };
  adjustments: { contributionRefunds: Decimal; p2pTransfers: Decimal };
  // Manual firm outflows coded as expenses (TxnCategory), summed by line label
  // (e.g. "Fines and penalties"). Positive magnitudes; reduce net assets.
  expenses: Map<string, Decimal>;
}

function periodConds(start: Date | null, end: Date | null, extra: Prisma.Sql[] = []): Prisma.Sql {
  const conds = [...extra];
  if (start) conds.push(Prisma.sql`p."createdAt" >= ${start}`);
  if (end) conds.push(Prisma.sql`p."createdAt" < ${end}`);
  return conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;
}

async function flowsBetween(start: Date | null, end: Date | null): Promise<Flows> {
  // G1: signed sums for non-ADJUSTMENT txns, by (txn type, account type, sign).
  const g1 = await prisma.$queryRaw<{ txn_type: string; acct_type: string; sign: string; total: string }[]>(Prisma.sql`
    SELECT t.type::text AS txn_type, la.type::text AS acct_type,
           CASE WHEN p.amount >= 0 THEN 'pos' ELSE 'neg' END AS sign,
           SUM(p.amount)::text AS total
    FROM "LedgerPosting" p
    JOIN "LedgerTxn" t ON t.id = p."txnId"
    JOIN "LedgerAccount" la ON la.id = p."accountId"
    ${periodConds(start, end, [Prisma.sql`t.type::text <> 'ADJUSTMENT'`])}
    GROUP BY 1, 2, 3
  `);
  const g1map = new Map<string, Decimal>();
  for (const r of g1) g1map.set(`${r.txn_type}|${r.acct_type}|${r.sign}`, money(r.total));
  const pick = (txn: string, acct: string, sign: "pos" | "neg") => g1map.get(`${txn}|${acct}|${sign}`) ?? money(0);

  // Δ EXTERNAL over the period (authoritative; cash delta = -delta).
  const extDeltaRows = await prisma.$queryRaw<{ total: string }[]>(Prisma.sql`
    SELECT COALESCE(SUM(p.amount), 0)::text AS total
    FROM "LedgerPosting" p
    JOIN "LedgerAccount" la ON la.id = p."accountId"
    ${periodConds(start, end, [Prisma.sql`la.type::text = 'EXTERNAL'`])}
  `);
  const extDelta = money(extDeltaRows[0]?.total ?? "0");

  const flows: Flows = {
    ext: {
      deposits: pick("DEPOSIT", "EXTERNAL", "neg").negated(),
      seed: pick("SEED", "EXTERNAL", "neg").negated(),
      directContributions: pick("CONTRIBUTION", "EXTERNAL", "neg").negated(),
      payouts: pick("PAYOUT", "EXTERNAL", "pos"),
      withdrawals: pick("WITHDRAWAL", "EXTERNAL", "pos"),
      refundReversals: money(0),
      manualOutflows: money(0),
      other: money(0),
      delta: extDelta,
    },
    deposits: {
      toWallets: pick("DEPOSIT", "USER", "pos"),
      toUnattributed: pick("DEPOSIT", "UNATTRIBUTED", "pos"),
      toFirmRevenue: pick("DEPOSIT", "OPERATING", "pos"),
    },
    contributionsToEscrow: pick("CONTRIBUTION", "CAMPAIGN", "pos"),
    netAssets: {
      seedBaseline: pick("SEED", "OPERATING", "pos"),
      feeRevenue: pick("CONTRIBUTION", "FEE", "pos"),
      firmRevenue: pick("DEPOSIT", "OPERATING", "pos"),
      capitalContributions: money(0),
      refundReversals: money(0),
      firmDraws: pick("WITHDRAWAL", "OPERATING", "neg").plus(pick("WITHDRAWAL", "FEE", "neg")),
      manualDistributions: money(0),
      unclassified: money(0),
    },
    adjustments: { contributionRefunds: money(0), p2pTransfers: money(0) },
    expenses: new Map<string, Decimal>(),
  };

  // G2: classify ADJUSTMENT txns individually (low volume; the 6 variants can't be
  // told apart by txn type alone - key off the account-type/sign shape + metadata).
  const adjTxns = await prisma.ledgerTxn.findMany({
    where: {
      type: "ADJUSTMENT",
      ...(start || end ? { createdAt: { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) } } : {}),
    },
    select: { id: true, metadata: true, postings: { select: { amount: true, account: { select: { type: true } } } } },
  });
  // Admin classification overlay: manual outflows coded as expenses vs distributions.
  const cats = adjTxns.length
    ? await prisma.txnCategory.findMany({ where: { txnId: { in: adjTxns.map((t) => t.id) } } })
    : [];
  const catByTxn = new Map(cats.map((c) => [c.txnId, c]));

  const legSum = (ps: { type: string; amt: Decimal }[], type: string, sign: "pos" | "neg") =>
    ps.filter((p) => p.type === type && (sign === "pos" ? p.amt.gt(0) : p.amt.lt(0))).reduce((a, p) => a.plus(p.amt), money(0));

  for (const txn of adjTxns) {
    const ps = txn.postings.map((p) => ({ type: p.account.type as string, amt: money(p.amount.toString()) }));
    const meta = (txn.metadata ?? {}) as Record<string, unknown>;
    const has = (t: string) => ps.some((p) => p.type === t);

    const isContributionRefund = "contributionId" in meta || (has("CAMPAIGN") && has("USER") && !has("EXTERNAL") && !has("OPERATING"));
    const isTransfer = meta.transfer === true || ps.every((p) => p.type === "USER");

    if (isContributionRefund) {
      flows.adjustments.contributionRefunds = flows.adjustments.contributionRefunds.plus(legSum(ps, "USER", "pos"));
      continue;
    }
    if (isTransfer) {
      flows.adjustments.p2pTransfers = flows.adjustments.p2pTransfers.plus(legSum(ps, "USER", "pos"));
      continue;
    }
    if (has("EXTERNAL")) {
      const extNeg = legSum(ps, "EXTERNAL", "neg"); // refund reversal (money back)
      const extPos = legSum(ps, "EXTERNAL", "pos"); // manual outflow (money out)
      if (extNeg.lt(0)) {
        flows.ext.refundReversals = flows.ext.refundReversals.plus(extNeg.negated());
        // A firm-withdrawal refund credits FEE/OPERATING -> reverses a distribution.
        flows.netAssets.refundReversals = flows.netAssets.refundReversals
          .plus(legSum(ps, "OPERATING", "pos"))
          .plus(legSum(ps, "FEE", "pos"));
      }
      if (extPos.gt(0)) {
        flows.ext.manualOutflows = flows.ext.manualOutflows.plus(extPos); // cash out either way
        const opFeeOut = legSum(ps, "OPERATING", "neg").plus(legSum(ps, "FEE", "neg")); // negative magnitude
        const cat = catByTxn.get(txn.id);
        if (cat && cat.category === "expense") {
          // Coded as an operating expense (e.g. a government fine) -> Expenses,
          // not a capital distribution.
          flows.expenses.set(cat.label, (flows.expenses.get(cat.label) ?? money(0)).plus(opFeeOut.negated()));
        } else {
          flows.netAssets.manualDistributions = flows.netAssets.manualDistributions.plus(opFeeOut);
        }
      }
      continue;
    }
    // No EXTERNAL leg, not a contribution refund or transfer: sweep / owner
    // injection -> credits OPERATING (float / capital contribution).
    const opPos = legSum(ps, "OPERATING", "pos");
    if (opPos.gt(0)) {
      flows.netAssets.capitalContributions = flows.netAssets.capitalContributions.plus(opPos);
    } else {
      flows.netAssets.unclassified = flows.netAssets.unclassified
        .plus(legSum(ps, "OPERATING", "pos")).plus(legSum(ps, "OPERATING", "neg"))
        .plus(legSum(ps, "FEE", "pos")).plus(legSum(ps, "FEE", "neg"));
    }
  }

  // Residual guard: EXTERNAL movement from any txn type NOT mapped above. Every
  // known LedgerTxnType is mapped (ESCHEAT is internal-only - CAMPAIGN escrow -> a
  // USER wallet - and never touches EXTERNAL, so it can never appear here), so this
  // is 0.00 until a new EXTERNAL-touching type is added without updating this report
  // - it surfaces the gap on the face of the statement instead of silently
  // unbalancing. Known-type timing differences are absorbed (visibly) by the
  // cash-flow timing bridge instead.
  const KNOWN = new Set(["DEPOSIT", "SEED", "CONTRIBUTION", "PAYOUT", "WITHDRAWAL", "ADJUSTMENT", "ESCHEAT"]);
  const extByType = await prisma.$queryRaw<{ txn_type: string; total: string }[]>(Prisma.sql`
    SELECT t.type::text AS txn_type, SUM(p.amount)::text AS total
    FROM "LedgerPosting" p
    JOIN "LedgerTxn" t ON t.id = p."txnId"
    JOIN "LedgerAccount" la ON la.id = p."accountId"
    ${periodConds(start, end, [Prisma.sql`la.type::text = 'EXTERNAL'`])}
    GROUP BY 1
  `);
  for (const r of extByType) if (!KNOWN.has(r.txn_type)) flows.ext.other = flows.ext.other.plus(money(r.total));

  return flows;
}

// ---- Cash-basis disbursements (money-out, status=SENT) -----------------------

async function sentSum(
  agg: (where: Prisma.WithdrawalWhereInput | Prisma.CampaignPayoutWhereInput | Prisma.FirmWithdrawalWhereInput | Prisma.FirmPayoutWhereInput) => Promise<{ _sum: { amount: Prisma.Decimal | null } }>,
  start: Date | null,
  end: Date | null,
): Promise<Decimal> {
  const where: { status: WithdrawalStatus; updatedAt?: { gte?: Date; lt?: Date } } = { status: WithdrawalStatus.SENT };
  if (start || end) where.updatedAt = { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) };
  const r = await agg(where);
  return money((r._sum.amount ?? 0).toString());
}

interface CashOut {
  payouts: Decimal; // creator payouts settled
  withdrawals: Decimal; // wallet withdrawals settled
  firmPayouts: Decimal; // player->firm payouts settled
  firmWithdrawals: Decimal; // firm capital withdrawals settled
}

async function cashDisbursements(start: Date | null, end: Date | null): Promise<CashOut> {
  const [payouts, withdrawals, firmPayouts, firmWithdrawals] = await Promise.all([
    sentSum((where) => prisma.campaignPayout.aggregate({ _sum: { amount: true }, where: where as Prisma.CampaignPayoutWhereInput }), start, end),
    sentSum((where) => prisma.withdrawal.aggregate({ _sum: { amount: true }, where: where as Prisma.WithdrawalWhereInput }), start, end),
    sentSum((where) => prisma.firmPayout.aggregate({ _sum: { amount: true }, where: where as Prisma.FirmPayoutWhereInput }), start, end),
    sentSum((where) => prisma.firmWithdrawal.aggregate({ _sum: { amount: true }, where: where as Prisma.FirmWithdrawalWhereInput }), start, end),
  ]);
  return { payouts, withdrawals, firmPayouts, firmWithdrawals };
}

// ---- Month enumeration (DB-backed; period.ts stays pure) ---------------------

export async function availableMonths(): Promise<{ value: string; label: string }[]> {
  const first = await prisma.ledgerTxn.findFirst({ orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  if (!first) return [{ value: monthKey(new Date()), label: monthPeriod(monthKey(new Date())).label }];
  const out: { value: string; label: string }[] = [];
  const start = new Date(Date.UTC(first.createdAt.getUTCFullYear(), first.createdAt.getUTCMonth(), 1));
  const now = new Date();
  const cursor = start;
  while (cursor <= now) {
    const key = monthKey(cursor);
    out.push({ value: key, label: monthPeriod(key).label });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out.reverse(); // newest first
}

// ---- Statements --------------------------------------------------------------

const S = (d: Decimal) => toMoneyString(d);
const EXACT = new Decimal("0.005"); // internal proofs are exact; this only absorbs display rounding

export interface BalanceSheet {
  asOfLabel: string;
  isCurrent: boolean;
  assets: { custodialCash: string };
  liabilities: { wallets: string; escrow: string; unattributed: string; total: string };
  netAssets: { operating: string; fee: string; total: string };
  totalAssets: string;
  totalClaims: string;
  proof: string;
  balanced: boolean;
  liveMemo: { realFirmBalance: string; inFlight: string; bookedPlusInFlight: string; drift: string; ok: boolean } | null;
}

export async function getBalanceSheet(period: Period): Promise<BalanceSheet> {
  const before = period.end;
  const bal = await balancesAsOf(before);
  const custodialCash = bal.EXTERNAL.negated();
  const wallets = bal.USER;
  const escrow = bal.CAMPAIGN;
  const unatt = bal.UNATTRIBUTED;
  const liabTotal = wallets.plus(escrow).plus(unatt);
  const netTotal = bal.OPERATING.plus(bal.FEE);
  const claims = liabTotal.plus(netTotal);
  const proof = custodialCash.minus(claims);
  const isCurrent = before === null;

  let liveMemo: BalanceSheet["liveMemo"] = null;
  if (isCurrent) {
    try {
      const r = await reconcile();
      liveMemo = {
        realFirmBalance: r.realFirmBalance,
        inFlight: r.inFlightWithdrawals,
        bookedPlusInFlight: toMoneyString(money(r.internalClaims).plus(money(r.inFlightWithdrawals))),
        drift: r.drift,
        ok: r.ok,
      };
    } catch {
      liveMemo = null; // DCAPI unreachable; the booked statement stands on its own
    }
  }

  return {
    asOfLabel: asOfLabel(period),
    isCurrent,
    assets: { custodialCash: S(custodialCash) },
    liabilities: { wallets: S(wallets), escrow: S(escrow), unattributed: S(unatt), total: S(liabTotal) },
    netAssets: { operating: S(bal.OPERATING), fee: S(bal.FEE), total: S(netTotal) },
    totalAssets: S(custodialCash),
    totalClaims: S(claims),
    proof: S(proof),
    balanced: proof.abs().lt(EXACT),
    liveMemo,
  };
}

export interface ActivityStatement {
  periodLabel: string;
  revenue: string; // total operating revenue = historical fee + firm/incidental (0.00 going forward)
  expenses: string; // total operating expenses (admin-coded manual outflows, e.g. fines)
  expenseLines: { label: string; amount: string }[];
  openingNetAssets: string;
  closingNetAssets: string;
  changeInNetAssets: string;
  components: {
    seedBaseline: string;
    feeRevenue: string; // historical 2% platform fee (pre-abolition)
    firmRevenue: string; // flagged if != 0
    firmRevenueFlagged: boolean;
    capitalContributions: string;
    refundReversals: string;
    firmDraws: string;
    manualDistributions: string;
    unclassified: string; // expect 0
  };
  componentsTie: boolean;
  disclosure: {
    depositsReceived: string;
    contributionsMoved: string;
    payoutsDisbursed: string;
    withdrawalsDisbursed: string;
    unidentifiedReceipts: string;
    refundsAndTransfers: string;
  };
}

export async function getActivityStatement(period: Period): Promise<ActivityStatement> {
  const { start, end } = period;
  const [openBal, closeBal, flows, cash] = await Promise.all([
    openingBalances(start),
    balancesAsOf(end),
    flowsBetween(start, end),
    cashDisbursements(start, end),
  ]);
  const opening = openBal.OPERATING.plus(openBal.FEE);
  const closing = closeBal.OPERATING.plus(closeBal.FEE);
  const change = closing.minus(opening);

  const totalExpenses = [...flows.expenses.values()].reduce((a, v) => a.plus(v), money(0));
  const na = flows.netAssets;
  const decompSum = na.seedBaseline
    .plus(na.feeRevenue)
    .plus(na.firmRevenue)
    .plus(na.capitalContributions)
    .plus(na.refundReversals)
    .plus(na.firmDraws)
    .plus(na.manualDistributions)
    .minus(totalExpenses); // coded expenses reduce net assets (outside distributions)
  const unclassified = change.minus(decompSum); // authoritative residual (expect 0)
  const operatingRevenue = na.feeRevenue.plus(na.firmRevenue); // fee + firm/incidental income
  const expenseLines = [...flows.expenses.entries()].map(([label, amt]) => ({ label, amount: S(amt) }));

  return {
    periodLabel: period.label,
    revenue: S(operatingRevenue),
    expenses: S(totalExpenses),
    expenseLines,
    openingNetAssets: S(opening),
    closingNetAssets: S(closing),
    changeInNetAssets: S(change),
    components: {
      seedBaseline: S(na.seedBaseline),
      feeRevenue: S(na.feeRevenue),
      firmRevenue: S(na.firmRevenue),
      firmRevenueFlagged: na.firmRevenue.abs().gte(new Decimal("0.01")),
      capitalContributions: S(na.capitalContributions),
      refundReversals: S(na.refundReversals),
      firmDraws: S(na.firmDraws),
      manualDistributions: S(na.manualDistributions),
      unclassified: S(unclassified),
    },
    componentsTie: unclassified.abs().lt(EXACT),
    disclosure: {
      depositsReceived: S(flows.ext.deposits),
      contributionsMoved: S(flows.contributionsToEscrow),
      payoutsDisbursed: S(cash.payouts),
      withdrawalsDisbursed: S(cash.withdrawals.plus(cash.firmPayouts)),
      unidentifiedReceipts: S(flows.deposits.toUnattributed),
      refundsAndTransfers: S(flows.adjustments.contributionRefunds.plus(flows.adjustments.p2pTransfers)),
    },
  };
}

export interface CashFlowStatement {
  periodLabel: string;
  openingCash: string;
  closingCash: string;
  receiptsDeposits: string;
  receiptsSeed: string;
  receiptsDirectContributions: string;
  payoutsSettled: string;
  withdrawalsSettled: string;
  firmPayoutsSettled: string;
  firmWithdrawalsSettled: string;
  manualOutflows: string;
  timingBridge: string; // reserved-but-not-yet-settled swing (cash basis <-> booked)
  otherUnclassified: string; // EXTERNAL residual (expect 0)
  netChange: string;
  ties: boolean;
}

export async function getCashFlows(period: Period): Promise<CashFlowStatement> {
  const { start, end } = period;
  const [openBal, closeBal, flows, cash] = await Promise.all([
    openingBalances(start),
    balancesAsOf(end),
    flowsBetween(start, end),
    cashDisbursements(start, end),
  ]);
  const openingCash = openBal.EXTERNAL.negated();
  const closingCash = closeBal.EXTERNAL.negated();
  const netChange = closingCash.minus(openingCash); // == -Δ EXTERNAL, authoritative

  const receipts = flows.ext.deposits.plus(flows.ext.seed).plus(flows.ext.directContributions);
  const settledOut = cash.payouts.plus(cash.withdrawals).plus(cash.firmPayouts).plus(cash.firmWithdrawals).plus(flows.ext.manualOutflows);
  // Timing bridge is the plug that reconciles cash-basis settlement to the booked
  // ledger position (reserves not yet sent, and prior reserves settled this period).
  const timingBridge = netChange.minus(receipts.minus(settledOut));

  return {
    periodLabel: period.label,
    openingCash: S(openingCash),
    closingCash: S(closingCash),
    receiptsDeposits: S(flows.ext.deposits),
    receiptsSeed: S(flows.ext.seed),
    receiptsDirectContributions: S(flows.ext.directContributions),
    payoutsSettled: S(cash.payouts),
    withdrawalsSettled: S(cash.withdrawals),
    firmPayoutsSettled: S(cash.firmPayouts),
    firmWithdrawalsSettled: S(cash.firmWithdrawals),
    manualOutflows: S(flows.ext.manualOutflows),
    timingBridge: S(timingBridge),
    otherUnclassified: S(flows.ext.other),
    netChange: S(netChange),
    ties: flows.ext.other.abs().lt(EXACT),
  };
}

export interface TrialBalance {
  asOfLabel: string;
  rows: { account: string; debit: string; credit: string }[];
  totalDebits: string;
  totalCredits: string;
  rawZero: string; // Σ all signed balances incl EXTERNAL (must be 0)
  balanced: boolean;
}

export async function getTrialBalance(period: Period): Promise<TrialBalance> {
  const bal = await balancesAsOf(period.end);
  const cash = bal.EXTERNAL.negated();
  const rows = [
    { account: "Custodial cash at Treasury (asset)", debit: S(cash), credit: "0.00" },
    { account: "Contributor wallets (liability)", debit: "0.00", credit: S(bal.USER) },
    { account: "Campaign escrow (liability)", debit: "0.00", credit: S(bal.CAMPAIGN) },
    { account: "Unidentified receipts (liability)", debit: "0.00", credit: S(bal.UNATTRIBUTED) },
    { account: "Operating capital (net assets)", debit: "0.00", credit: S(bal.OPERATING) },
    { account: "Legacy fee reserve (net assets)", debit: "0.00", credit: S(bal.FEE) },
  ];
  const totalDebits = cash;
  const totalCredits = bal.USER.plus(bal.CAMPAIGN).plus(bal.UNATTRIBUTED).plus(bal.OPERATING).plus(bal.FEE);
  const rawZero = bal.USER.plus(bal.CAMPAIGN).plus(bal.FEE).plus(bal.OPERATING).plus(bal.EXTERNAL).plus(bal.UNATTRIBUTED);
  return {
    asOfLabel: asOfLabel(period),
    rows,
    totalDebits: S(totalDebits),
    totalCredits: S(totalCredits),
    rawZero: S(rawZero),
    balanced: totalDebits.minus(totalCredits).abs().lt(EXACT) && rawZero.abs().lt(EXACT),
  };
}

export interface FinancialReport {
  period: { key: string; label: string; start: string | null; end: string | null };
  balanceSheet: BalanceSheet;
  activity: ActivityStatement;
  cashFlows: CashFlowStatement;
  trialBalance: TrialBalance;
}

/** The full statement set for a period (page, print, packs, CSV all use this). */
export async function getFinancialReport(period: Period): Promise<FinancialReport> {
  const [balanceSheet, activity, cashFlows, trialBalance] = await Promise.all([
    getBalanceSheet(period),
    getActivityStatement(period),
    getCashFlows(period),
    getTrialBalance(period),
  ]);
  return {
    period: { key: period.key, label: period.label, start: period.start?.toISOString() ?? null, end: period.end?.toISOString() ?? null },
    balanceSheet,
    activity,
    cashFlows,
    trialBalance,
  };
}

// ---- General ledger (complete; no silent truncation) ------------------------

export interface GlRow {
  createdAt: string;
  txnId: string;
  seq: string;
  txnType: string;
  memo: string;
  account: string;
  accountType: string;
  amount: string;
  balanceAfter: string;
}

/**
 * Every posting in the period, chronological (seq asc), fetched in complete pages
 * via the unique `seq` cursor - no row cap, because a truncated general ledger is
 * an audit-integrity failure.
 */
const GL_INCLUDE = {
  txn: { select: { type: true, memo: true } },
  account: { select: { key: true, type: true, userId: true, user: { select: { name: true, minecraftLink: { select: { playerName: true } } } } } },
} satisfies Prisma.LedgerPostingInclude;
type GlPayload = Prisma.LedgerPostingGetPayload<{ include: typeof GL_INCLUDE }>;

export async function generalLedgerRows(start: Date | null, end: Date | null): Promise<GlRow[]> {
  const periodWhere: Prisma.LedgerPostingWhereInput =
    start || end ? { createdAt: { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) } } : {};
  const out: GlRow[] = [];
  let cursor: bigint | null = null;
  const BATCH = 5000;
  for (;;) {
    const batch: GlPayload[] = await prisma.ledgerPosting.findMany({
      where: cursor != null ? { AND: [periodWhere, { seq: { gt: cursor } }] } : periodWhere,
      orderBy: { seq: "asc" },
      take: BATCH,
      include: GL_INCLUDE,
    });
    if (batch.length === 0) break;
    for (const p of batch) {
      const a = p.account;
      const label = a.key ?? a.user?.minecraftLink?.playerName ?? a.user?.name ?? (a.userId ? a.userId.slice(0, 8) : p.accountId);
      out.push({
        createdAt: p.createdAt.toISOString(),
        txnId: p.txnId,
        seq: p.seq.toString(),
        txnType: p.txn.type,
        memo: p.txn.memo ?? "",
        account: label,
        accountType: a.type,
        amount: p.amount.toString(),
        balanceAfter: p.balanceAfter.toString(),
      });
    }
    cursor = batch[batch.length - 1].seq;
    if (batch.length < BATCH) break;
  }
  return out;
}

// ---- CSV exports -------------------------------------------------------------

export const FINANCIAL_EXPORT_TYPES = ["balance", "activity", "cashflows", "trialbalance", "gl"] as const;
export type FinancialExportType = (typeof FINANCIAL_EXPORT_TYPES)[number];

export async function buildFinancialCsv(type: string, period: Period): Promise<string | null> {
  switch (type) {
    case "balance": {
      const b = await getBalanceSheet(period);
      return toCsv(
        ["line", "amount"],
        [
          [`Statement of Financial Position (${b.asOfLabel})`, ""],
          ["ASSETS", ""],
          ["Custodial cash held at Treasury (booked)", b.assets.custodialCash],
          ["Total assets", b.totalAssets],
          ["LIABILITIES (funds held for others)", ""],
          ["Contributor wallets", b.liabilities.wallets],
          ["Campaign escrow", b.liabilities.escrow],
          ["Unidentified receipts", b.liabilities.unattributed],
          ["Total liabilities", b.liabilities.total],
          ["NET ASSETS (without donor restrictions)", ""],
          ["Operating capital", b.netAssets.operating],
          ["Legacy fee reserve", b.netAssets.fee],
          ["Total net assets", b.netAssets.total],
          ["Total liabilities and net assets", b.totalClaims],
          ["Proof (assets - liabilities - net assets)", b.proof],
        ],
      );
    }
    case "activity": {
      const a = await getActivityStatement(period);
      return toCsv(
        ["line", "amount"],
        [
          [`Statement of Activities (${a.periodLabel})`, ""],
          ["Platform fee revenue (historical)", a.components.feeRevenue],
          ["Other income", a.components.firmRevenue],
          ["Total support and revenue", a.revenue],
          ...a.expenseLines.map((l) => [l.label, l.amount] as [string, string]),
          ["Total expenses", a.expenses],
          ["Opening net assets", a.openingNetAssets],
          ["Custodial baseline established at inception", a.components.seedBaseline],
          ["Owner capital contributions", a.components.capitalContributions],
          ["Reversed firm distributions", a.components.refundReversals],
          ["Firm capital draws", a.components.firmDraws],
          ["Manual firm distributions", a.components.manualDistributions],
          ["Unclassified (expected 0)", a.components.unclassified],
          ["Change in net assets", a.changeInNetAssets],
          ["Closing net assets", a.closingNetAssets],
          ["-- Custodial pass-through disclosure (not revenue/expense) --", ""],
          ["Deposits received into wallets", a.disclosure.depositsReceived],
          ["Contributions moved to escrow", a.disclosure.contributionsMoved],
          ["Creator payouts disbursed (settled)", a.disclosure.payoutsDisbursed],
          ["Wallet withdrawals disbursed (settled)", a.disclosure.withdrawalsDisbursed],
          ["Unidentified receipts pending attribution", a.disclosure.unidentifiedReceipts],
          ["Refunds and internal transfers", a.disclosure.refundsAndTransfers],
        ],
      );
    }
    case "cashflows": {
      const c = await getCashFlows(period);
      const neg = (s: string) => (s === "0.00" ? "0.00" : `-${s}`);
      return toCsv(
        ["line", "amount"],
        [
          [`Statement of Cash Flows (${c.periodLabel})`, ""],
          ["Opening custodial cash (booked)", c.openingCash],
          ["Deposits and receipts", c.receiptsDeposits],
          ["Custodial baseline established", c.receiptsSeed],
          ["Direct external contributions", c.receiptsDirectContributions],
          ["Creator payouts settled", neg(c.payoutsSettled)],
          ["Wallet withdrawals settled", neg(c.withdrawalsSettled)],
          ["Firm payouts settled", neg(c.firmPayoutsSettled)],
          ["Firm capital withdrawals settled", neg(c.firmWithdrawalsSettled)],
          ["Manual firm outflows", neg(c.manualOutflows)],
          ["Timing (reserved vs settled, net)", c.timingBridge],
          ["Other/unclassified (expected 0)", c.otherUnclassified],
          ["Net change in cash", c.netChange],
          ["Closing custodial cash (booked)", c.closingCash],
        ],
      );
    }
    case "trialbalance": {
      const t = await getTrialBalance(period);
      return toCsv(
        ["account", "debit", "credit"],
        [
          ...t.rows.map((r) => [r.account, r.debit, r.credit]),
          ["TOTAL", t.totalDebits, t.totalCredits],
          ["Raw sum incl. EXTERNAL (must be 0)", t.rawZero, ""],
        ],
      );
    }
    case "gl": {
      const rows = await generalLedgerRows(period.start, period.end);
      return toCsv(
        ["createdAt", "seq", "txnId", "txnType", "memo", "account", "accountType", "amount", "balanceAfter"],
        rows.map((r) => [r.createdAt, r.seq, r.txnId, r.txnType, r.memo, r.account, r.accountType, r.amount, r.balanceAfter]),
      );
    }
    default:
      return null;
  }
}

// keep `cell` reachable for callers importing from here (parity with reports.ts)
export { cell };
