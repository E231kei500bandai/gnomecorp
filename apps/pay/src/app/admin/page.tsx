import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getAdminStatus } from "@/lib/admin/status";
import { getOverviewData } from "@/lib/admin/overview";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, Kpi, KpiGrid, Pill, Money, Bars, TableWrap, AdminEmpty } from "@/components/admin/ui";
import { RunReconcileForm } from "./ops/forms";

export const metadata = { title: "Overview · GnomeBeacon" };
export const dynamic = "force-dynamic";

function ageLabel(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m ago`;
}

export default async function AdminOverviewPage() {
  const user = await requireArea("overview");
  const [s, o] = await Promise.all([getAdminStatus(), getOverviewData()]);
  const snap = o.snapshot;
  const canRun = can(user.role, "ops", "write");
  const surplusNeg = snap?.surplus.startsWith("-") ?? false;

  const queues: { label: string; value: number; href: string; tone?: "warn" | "neg" }[] = [
    { label: "Campaign review", value: s.pendingCampaigns, href: "/admin/ads", tone: "warn" },
    { label: "Publisher review", value: s.pendingPublishers, href: "/admin/ads/publishers", tone: "warn" },
    { label: "Payouts stuck", value: s.payoutsToAction, href: "/admin/ads/payouts", tone: "neg" },
    { label: "Withdrawals stuck", value: s.adWithdrawalsToAction, href: "/admin/ads/payouts", tone: "neg" },
    { label: "Unmatched deposits", value: s.openDeposits, href: "/admin/ads/deposits", tone: "warn" },
    { label: "Money ops stuck", value: s.moneyOpsToAction, href: "/admin/money", tone: "neg" },
    { label: "Open conflicts", value: s.openConflicts, href: "/admin/conflicts", tone: "warn" },
    { label: "Quarantined postings", value: s.openQuarantine, href: "/admin/ops", tone: "neg" },
  ];

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Money"
        bare
        action={
          <div className="flex items-center gap-2">
            {snap && (
              <>
                <Pill tone={snap.solvent ? "pos" : "neg"}>{snap.solvent ? "solvent" : "insolvent"}</Pill>
                {snap.driftCount > 0 && <Pill tone="neg">{snap.driftCount} drift(s)</Pill>}
                <span className={`text-xs adm-num ${snap.ageMs > 2 * 3_600_000 ? "adm-warn" : "adm-faint"}`} title={formatAdminDate(snap.at, "datetime")}>
                  {ageLabel(snap.ageMs)}
                </span>
              </>
            )}
            {canRun && <RunReconcileForm />}
          </div>
        }
      >
        {snap ? (
          <KpiGrid cols={6}>
            <Kpi label="Float" value={<Money amount={snap.float} />} />
            <Kpi label="Advertiser credit" value={<Money amount={snap.advertiserCredit} />} />
            <Kpi label="Publisher liability" value={<Money amount={snap.publisherLiability} />} />
            <Kpi label="Pending payouts" value={<Money amount={snap.pendingPayouts} />} />
            <Kpi label="Pending withdrawals" value={<Money amount={snap.pendingWithdrawals} />} />
            <Kpi label="Surplus" value={<Money amount={snap.surplus} />} tone={surplusNeg ? "neg" : "pos"} />
          </KpiGrid>
        ) : (
          <div className="adm-card">
            <AdminEmpty>No reconcile snapshot yet.</AdminEmpty>
          </div>
        )}
      </Section>

      <Section title="Needs action" bare>
        <KpiGrid>
          {queues.map((q) => (
            <Link key={q.label} href={q.href} className="block">
              <Kpi label={q.label} value={q.value} tone={q.value ? q.tone : undefined} />
            </Link>
          ))}
        </KpiGrid>
      </Section>

      <Section title="Today (UTC)" bare>
        <KpiGrid>
          <Kpi label="Requests" value={o.today.requests} />
          <Kpi label="Paid fills" value={o.today.paidFills} />
          <Kpi label="House fills" value={o.today.houseFills} />
          <Kpi label="No fill" value={o.today.noFills} />
          <Kpi label="Billed impressions" value={o.today.impressions} />
          <Kpi label="Billed clicks" value={o.today.clicks} />
          <Kpi label="Spend" value={<Money amount={o.today.spend} />} />
          <Kpi label="Beacon rejects" value={o.today.beaconRejects} tone={o.today.beaconRejects ? "warn" : undefined} />
        </KpiGrid>
      </Section>

      <Section title="Spend, last 14 days">
        <div className="p-3">
          <Bars data={o.spendTrend} />
        </div>
      </Section>

      <Section
        title="Recent audit"
        action={
          <Link href="/admin/audit" className="adm-link text-xs">
            View all
          </Link>
        }
      >
        {o.recentAudit.length === 0 ? (
          <AdminEmpty>No audit entries.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {o.recentAudit.map((a) => (
                  <tr key={a.id}>
                    <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(a.at, "datetime")}</td>
                    <td className="adm-num adm-dim whitespace-nowrap" title={a.actor ?? ""}>
                      {a.actor ? (a.actor.length > 12 ? a.actor.slice(0, 8) : a.actor) : "-"}
                    </td>
                    <td className="adm-num">{a.action}</td>
                    <td className="adm-faint adm-num max-w-[24rem] truncate text-[0.7rem]" title={a.detail ?? ""}>
                      {a.detail ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}
