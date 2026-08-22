import { clsx } from "clsx";
import { Section, Money, Pill, group } from "@/components/admin/ui";
import type { FinancialReport } from "@/lib/financials";

/** Reporting-entity identity shown on the face of the filed statements. */
export interface EntityInfo {
  legalName: string;
  taxId: string;
  address: string;
  jurisdiction: string;
  treasuryAccountId: number;
}

function NotSet() {
  return <span className="adm-warn text-[0.7rem]">(not set)</span>;
}

/** Render an outflow magnitude as a signed figure, but keep zero as "0.00". */
const neg = (s: string) => (s === "0.00" ? "0.00" : `-${s}`);

/** Entity + period header printed at the top of the statement packet. */
export function StatementHeader({ entity, report }: { entity: EntityInfo; report: FinancialReport }) {
  return (
    <div className="space-y-1">
      <h1 className="text-lg font-semibold tracking-tight">{entity.legalName || <NotSet />}</h1>
      <div className="adm-faint text-xs space-x-2">
        <span>Custodial non-profit · {entity.jurisdiction}</span>
        <span>·</span>
        <span>Treasury account #{entity.treasuryAccountId}</span>
        <span>·</span>
        <span>Tax ID: {entity.taxId || <NotSet />}</span>
        {entity.address && (
          <>
            <span>·</span>
            <span>{entity.address}</span>
          </>
        )}
      </div>
      <div className="text-sm font-medium pt-1">Financial statements - {report.period.label}</div>
      <p className="adm-faint text-[0.7rem] max-w-3xl leading-relaxed">
        Prepared on a cash basis for money disbursed (recognized when settled at the Treasury). GnomeFundMe charges no
        fee and operates as a custodial pass-through: contributions, deposits and payouts flow through funds held for
        others and are neither revenue nor expense of the organization. Internal proofs are exact ($0.00); the live bank
        reconciliation carries a $0.001 tolerance. Figures reconstructed from the append-only double-entry ledger.
      </p>
    </div>
  );
}

/** One statement line: label (optionally indented) + right-aligned amount. */
function Line({
  label,
  amount,
  strong,
  indent,
  top,
  tone,
  note,
}: {
  label: string;
  amount?: string;
  strong?: boolean;
  indent?: boolean;
  top?: boolean;
  tone?: "pos" | "neg" | "warn";
  note?: string;
}) {
  return (
    <tr className={clsx(strong && "font-semibold", top && "border-t border-[var(--adm-border)]")}>
      <td className={clsx("py-1", indent && "pl-5")}>
        {label}
        {note && <span className="adm-faint text-[0.7rem]"> {note}</span>}
      </td>
      <td className="num py-1">{amount != null ? <Money amount={amount} className={tone ? `adm-${tone}` : undefined} /> : null}</td>
    </tr>
  );
}

function Head({ label }: { label: string }) {
  return (
    <tr>
      <td colSpan={2} className="pt-2 pb-0.5 text-[0.62rem] uppercase tracking-wider adm-faint">
        {label}
      </td>
    </tr>
  );
}

export function BalanceSheetView({ report }: { report: FinancialReport }) {
  const b = report.balanceSheet;
  return (
    <Section
      title="Statement of Financial Position"
      right={
        <span className="flex items-center gap-2">
          <span className="adm-faint text-xs">{b.asOfLabel}</span>
          <Pill tone={b.balanced ? "pos" : "neg"}>{b.balanced ? "balanced" : "out of balance"}</Pill>
        </span>
      }
    >
      <table className="adm-table w-full">
        <tbody>
          <Head label="Assets" />
          <Line label="Custodial cash held at Treasury (booked)" amount={b.assets.custodialCash} indent />
          <Line label="Total assets" amount={b.totalAssets} strong top />

          <Head label="Liabilities - funds held for others" />
          <Line label="Contributor wallet balances" amount={b.liabilities.wallets} indent />
          <Line label="Campaign escrow held for creators" amount={b.liabilities.escrow} indent />
          <Line
            label="Unidentified receipts (suspense)"
            amount={b.liabilities.unattributed}
            indent
            tone={b.liabilities.unattributed !== "0.00" ? "warn" : undefined}
          />
          <Line label="Total liabilities" amount={b.liabilities.total} strong top />

          <Head label="Net assets - without donor restrictions" />
          <Line label="Operating capital" amount={b.netAssets.operating} indent />
          <Line label="Legacy fee reserve" amount={b.netAssets.fee} indent note="(0 going forward)" />
          <Line label="Total net assets" amount={b.netAssets.total} strong top />

          <Line label="Total liabilities and net assets" amount={b.totalClaims} strong top />
          <Line label="Proof (assets − liabilities − net assets)" amount={b.proof} tone={b.balanced ? "pos" : "neg"} />
        </tbody>
      </table>
      {b.liveMemo && (
        <div className="mt-3 pt-2 border-t border-[var(--adm-border)] text-[0.7rem] adm-faint space-y-0.5">
          <div className="uppercase tracking-wider text-[0.6rem]">Live bank reconciliation (now)</div>
          <div className="flex flex-wrap gap-x-4 gap-y-0.5 adm-num">
            <span>Booked + in-flight: ${group(b.liveMemo.bookedPlusInFlight)}</span>
            <span>Treasury balance: ${group(b.liveMemo.realFirmBalance)}</span>
            <span>In-flight: ${group(b.liveMemo.inFlight)}</span>
            <span>
              Drift: ${group(b.liveMemo.drift)}{" "}
              <Pill tone={b.liveMemo.ok ? "pos" : "neg"}>{b.liveMemo.ok ? "reconciled" : "drift"}</Pill>
            </span>
          </div>
        </div>
      )}
    </Section>
  );
}

export function ActivityView({ report }: { report: FinancialReport }) {
  const a = report.activity;
  return (
    <Section
      title="Statement of Activities"
      right={
        <span className="flex items-center gap-2">
          <span className="adm-faint text-xs">{a.periodLabel}</span>
          <Pill tone={a.componentsTie ? "pos" : "neg"}>{a.componentsTie ? "ties" : "unreconciled"}</Pill>
        </span>
      }
    >
      <table className="adm-table w-full">
        <tbody>
          <Head label="Support and revenue" />
          <Line label="Platform fee revenue (historical)" amount={a.components.feeRevenue} indent />
          <Line label="Other income" amount={a.components.firmRevenue} indent note={a.components.firmRevenueFlagged ? "⚠ review" : undefined} tone={a.components.firmRevenueFlagged ? "warn" : undefined} />
          <Line label="Total support and revenue" amount={a.revenue} strong top />
          <Head label="Expenses" />
          {a.expenseLines.length > 0 ? (
            a.expenseLines.map((l) => <Line key={l.label} label={l.label} amount={l.amount} indent />)
          ) : (
            <Line label="Operating expenses" amount="0.00" indent note="(none)" />
          )}
          <Line label="Total expenses" amount={a.expenses} strong top />

          <Head label="Change in net assets" />
          <Line label="Opening net assets" amount={a.openingNetAssets} indent />
          <Line label="Operating revenue (above)" amount={a.revenue} indent />
          <Line label="Operating expenses (above)" amount={neg(a.expenses)} indent tone={a.expenses !== "0.00" ? "neg" : undefined} />
          <Line label="Custodial baseline established at inception" amount={a.components.seedBaseline} indent />
          <Line label="Owner capital contributions" amount={a.components.capitalContributions} indent />
          <Line label="Reversed firm distributions" amount={a.components.refundReversals} indent />
          <Line label="Firm capital draws" amount={a.components.firmDraws} indent />
          <Line label="Manual firm distributions" amount={a.components.manualDistributions} indent />
          {a.components.unclassified !== "0.00" && (
            <Line label="Unclassified movement" amount={a.components.unclassified} indent tone="warn" note="⚠ should be $0" />
          )}
          <Line label="Change in net assets" amount={a.changeInNetAssets} strong top />
          <Line label="Closing net assets" amount={a.closingNetAssets} strong />
        </tbody>
      </table>

      <div className="mt-3 pt-2 border-t border-[var(--adm-border)]">
        <div className="text-[0.62rem] uppercase tracking-wider adm-faint mb-1">
          Custodial pass-through disclosure - not revenue or expense of the organization
        </div>
        <table className="adm-table w-full">
          <tbody>
            <Line label="Deposits received" amount={a.disclosure.depositsReceived} indent />
            <Line label="Contributions moved to escrow" amount={a.disclosure.contributionsMoved} indent />
            <Line label="Creator payouts disbursed (settled)" amount={a.disclosure.payoutsDisbursed} indent />
            <Line label="Wallet withdrawals disbursed (settled)" amount={a.disclosure.withdrawalsDisbursed} indent />
            <Line label="Unidentified receipts pending attribution" amount={a.disclosure.unidentifiedReceipts} indent />
            <Line label="Refunds and internal transfers" amount={a.disclosure.refundsAndTransfers} indent />
          </tbody>
        </table>
      </div>
    </Section>
  );
}

export function CashFlowView({ report }: { report: FinancialReport }) {
  const c = report.cashFlows;
  return (
    <Section
      title="Statement of Cash Flows"
      right={
        <span className="flex items-center gap-2">
          <span className="adm-faint text-xs">{c.periodLabel}</span>
          <Pill tone={c.ties ? "pos" : "neg"}>{c.ties ? "ties" : "unreconciled"}</Pill>
        </span>
      }
    >
      <table className="adm-table w-full">
        <tbody>
          <Line label="Opening custodial cash (booked)" amount={c.openingCash} strong />
          <Head label="Custodial receipts" />
          <Line label="Deposits and receipts" amount={c.receiptsDeposits} indent />
          {c.receiptsSeed !== "0.00" && <Line label="Custodial baseline established" amount={c.receiptsSeed} indent />}
          {c.receiptsDirectContributions !== "0.00" && (
            <Line label="Direct external contributions" amount={c.receiptsDirectContributions} indent />
          )}
          <Head label="Custodial disbursements (settled)" />
          <Line label="Creator payouts" amount={neg(c.payoutsSettled)} indent tone="neg" />
          <Line label="Wallet withdrawals" amount={neg(c.withdrawalsSettled)} indent tone="neg" />
          <Line label="Firm payouts" amount={neg(c.firmPayoutsSettled)} indent tone="neg" />
          <Line label="Firm capital withdrawals" amount={neg(c.firmWithdrawalsSettled)} indent tone="neg" />
          {c.manualOutflows !== "0.00" && <Line label="Manual firm outflows" amount={neg(c.manualOutflows)} indent tone="neg" />}
          <Line
            label="Timing - reserved vs settled (net)"
            amount={c.timingBridge}
            indent
            note="reconciles cash-basis settlement to the booked ledger position"
          />
          {c.otherUnclassified !== "0.00" && (
            <Line label="Other / unclassified movement" amount={c.otherUnclassified} indent tone="warn" note="⚠ should be $0" />
          )}
          <Line label="Net change in cash" amount={c.netChange} strong top />
          <Line label="Closing custodial cash (booked)" amount={c.closingCash} strong />
        </tbody>
      </table>
    </Section>
  );
}

export function TrialBalanceView({ report }: { report: FinancialReport }) {
  const t = report.trialBalance;
  return (
    <Section
      title="Trial Balance"
      right={
        <span className="flex items-center gap-2">
          <span className="adm-faint text-xs">{t.asOfLabel}</span>
          <Pill tone={t.balanced ? "pos" : "neg"}>{t.balanced ? "balanced" : "out of balance"}</Pill>
        </span>
      }
    >
      <table className="adm-table w-full">
        <thead>
          <tr>
            <th>Account</th>
            <th className="num">Debit</th>
            <th className="num">Credit</th>
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r) => (
            <tr key={r.account}>
              <td className="py-1">{r.account}</td>
              <td className="num py-1">{r.debit !== "0.00" ? <Money amount={r.debit} /> : <span className="adm-faint">-</span>}</td>
              <td className="num py-1">{r.credit !== "0.00" ? <Money amount={r.credit} /> : <span className="adm-faint">-</span>}</td>
            </tr>
          ))}
          <tr className="font-semibold border-t border-[var(--adm-border)]">
            <td className="py-1">Total</td>
            <td className="num py-1"><Money amount={t.totalDebits} /></td>
            <td className="num py-1"><Money amount={t.totalCredits} /></td>
          </tr>
          <tr>
            <td className="py-1 adm-faint text-[0.7rem]">Raw sum incl. EXTERNAL (must be $0)</td>
            <td className="num py-1" colSpan={2}>
              <Money amount={t.rawZero} className={t.balanced ? "adm-pos" : "adm-neg"} />
            </td>
          </tr>
        </tbody>
      </table>
    </Section>
  );
}

/** All four statements in filing order. Used by the admin page and the print page. */
export function FinancialStatements({ report }: { report: FinancialReport }) {
  return (
    <>
      <BalanceSheetView report={report} />
      <ActivityView report={report} />
      <CashFlowView report={report} />
      <TrialBalanceView report={report} />
    </>
  );
}
