import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { reconcile, getReconciliationHistory, type ReconcileReport } from "@/lib/reconcile";
import { Section, Kpi, KpiGrid, Money, Pill } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

export default async function ReconcileHistoryPage() {
  await requireArea("financials");
  const history = await getReconciliationHistory();

  let live: ReconcileReport | null = null;
  let liveErr: string | null = null;
  try {
    live = await reconcile();
  } catch (e) {
    liveErr = e instanceof Error ? e.message : String(e);
  }

  return (
    <>
      <Section
        title="Custodial reconciliation - live"
        right={
          <span className="flex items-center gap-2">
            <Link href="/admin/financials" className="adm-link text-xs">
              ← Financials
            </Link>
            {liveErr ? <Pill tone="warn">unavailable</Pill> : live ? <Pill tone={live.ok ? "pos" : "neg"}>{live.ok ? "reconciled" : "drift"}</Pill> : null}
          </span>
        }
      >
        {liveErr ? (
          <p className="adm-neg text-xs">Treasury API: {liveErr}</p>
        ) : live ? (
          <KpiGrid cols={4}>
            <Kpi label="Treasury balance" value={<Money amount={live.realFirmBalance} />} />
            <Kpi label="Internal claims" value={<Money amount={live.internalClaims} />} />
            <Kpi label="In-flight" value={<Money amount={live.inFlightWithdrawals} />} />
            <Kpi label="Drift" value={<Money amount={live.drift} />} tone={live.ok ? undefined : "neg"} />
          </KpiGrid>
        ) : null}
        <p className="adm-faint text-[0.68rem] mt-2">
          Snapshots below are captured at month-end close (a past reconciliation can't be recomputed - it reads the live
          bank balance and current in-flight outflows). Drift months are recorded as they are.
        </p>
      </Section>

      <Section title="Snapshots" right={<span className="adm-faint text-xs adm-num">{history.length}</span>}>
        {history.length === 0 ? (
          <p className="text-xs adm-dim">No reconciliation snapshots yet. Run scripts/close-month-reconcile.ts at each month-end.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>As of</th>
                  <th className="num">Treasury</th>
                  <th className="num">Claims</th>
                  <th className="num">In-flight</th>
                  <th className="num">Drift</th>
                  <th>Status</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id}>
                    <td className="adm-num adm-dim whitespace-nowrap">{r.asOf.replace("T", " ").slice(0, 19)}</td>
                    <td className="num"><Money amount={r.realFirmBalance} /></td>
                    <td className="num"><Money amount={r.internalClaims} /></td>
                    <td className="num"><Money amount={r.inFlight} /></td>
                    <td className="num"><Money amount={r.drift} className={r.ok ? undefined : "adm-neg"} /></td>
                    <td><Pill tone={r.ok ? "pos" : "neg"}>{r.ok ? "reconciled" : "drift"}</Pill></td>
                    <td className="adm-faint text-[0.7rem] max-w-[16rem] truncate">{r.note ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
