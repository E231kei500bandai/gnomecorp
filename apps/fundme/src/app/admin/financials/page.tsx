import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { resolvePeriod } from "@/lib/period";
import { getFinancialReport, availableMonths, FINANCIAL_EXPORT_TYPES } from "@/lib/financials";
import { env } from "@/lib/env";
import { Section } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { StatementHeader, FinancialStatements, type EntityInfo } from "@/components/admin/financial-statements";

export const dynamic = "force-dynamic";

const EXPORT_LABELS: Record<string, string> = {
  balance: "Balance sheet",
  activity: "Activities",
  cashflows: "Cash flows",
  trialbalance: "Trial balance",
  gl: "General ledger",
};

export default async function FinancialsPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  await requireArea("financials");
  const sp = await searchParams;
  const period = resolvePeriod(sp.period);
  const [months, report] = await Promise.all([availableMonths(), getFinancialReport(period)]);

  const entity: EntityInfo = {
    legalName: env.orgLegalName(),
    taxId: env.orgTaxId(),
    address: env.orgAddress(),
    jurisdiction: env.orgJurisdiction(),
    treasuryAccountId: env.firmAccountId(),
  };

  const periodOptions = [{ value: "all", label: "All time (inception → now)" }, ...months];
  const qs = `period=${encodeURIComponent(period.key)}`;

  return (
    <>
      <Section
        title="Financial statements"
        right={
          <form method="get" className="flex items-center gap-2">
            <AutoSubmitSelect name="period" defaultValue={period.key} options={periodOptions} aria-label="Reporting period" className="adm-select" />
          </form>
        }
      >
        <StatementHeader entity={entity} report={report} />

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <a href={`/admin/financials/pdf?${qs}`} target="_blank" rel="noreferrer" className="adm-btn font-semibold">
            Financial statements (PDF)
          </a>
          <span className="adm-faint text-[0.62rem] uppercase tracking-wider mx-1">Data exports</span>
          {FINANCIAL_EXPORT_TYPES.map((t) => (
            <a key={t} href={`/admin/financials/export/${t}?${qs}`} className="adm-btn">
              {EXPORT_LABELS[t]} .csv
            </a>
          ))}
          <Link href="/admin/financials/packs" className="adm-btn">
            Report packs
          </Link>
          <Link href="/admin/financials/reconcile" className="adm-btn">
            Reconciliation history
          </Link>
        </div>

        {(!entity.taxId || !entity.address) && (
          <p className="mt-2 text-[0.7rem] adm-warn">
            Set ORG_TAX_ID and ORG_ADDRESS (and ORG_LEGAL_NAME) in the environment before filing - the statements render
            a visible "(not set)" placeholder until then.
          </p>
        )}
      </Section>

      <FinancialStatements report={report} />
    </>
  );
}
