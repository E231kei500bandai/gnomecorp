import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getTreasuryReport } from "@/lib/treasury";
import { getFirmWithdrawable } from "@/lib/firm-withdrawals";
import { getPlayerDirectory, type DirectoryRow } from "@/lib/reports";
import { money } from "@/lib/money";
import { Kpi, KpiGrid, Section, Money, Num, AdminEmpty } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { FirmWithdrawForm } from "@/components/forms/firm-withdraw-form";

export const dynamic = "force-dynamic";

export default async function TreasuryPage() {
  const me = await requireArea("treasury");
  const canWrite = can(me.role, "treasury", "write");
  const [t, withdrawable, creators, supporters] = await Promise.all([
    getTreasuryReport(),
    getFirmWithdrawable(),
    getPlayerDirectory({ sort: "raised", filter: "creators" }),
    getPlayerDirectory({ sort: "supported" }),
  ]);

  const topCreators = creators.filter((p) => money(p.raised).gt(0)).slice(0, 8);
  const topSupporters = supporters.filter((p) => money(p.supported).gt(0)).slice(0, 8);

  return (
    <>
      <KpiGrid cols={4}>
        <Kpi label="Net capital in" value={<Money amount={t.capital} />} sub={`${t.capitalInjected} in · ${t.capitalReturned} out`} />
        <Kpi label="Profit (lifetime earned)" value={<Money amount={t.profit} />} tone={money(t.profit).gte(0) ? "pos" : "neg"} />
        <Kpi label="Fees earned" value={<Money amount={t.feesEarned} />} sub={`${t.fee} undrawn`} />
        <Kpi label="Operating capital" value={<Money amount={t.operating} />} />
      </KpiGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Custodied for others">
          <KpiGrid cols={3}>
            <Kpi label="Publication escrow" value={<Money amount={t.escrow} />} />
            <Kpi label="Wallet float" value={<Money amount={t.wallets} />} />
            <Kpi label="Unattributed" value={<Money amount={t.unattributed} />} tone={money(t.unattributed).gt(0) ? "warn" : undefined} />
          </KpiGrid>
        </Section>
        <Section title="Flows (lifetime)">
          <KpiGrid cols={3}>
            <Kpi label="Deposits in" value={<Money amount={t.flows.deposits} />} tone="pos" />
            <Kpi label="Revenue (gross)" value={<Money amount={t.flows.revenueGross} />} sub={`${t.flows.revenueNet} net`} />
            <Kpi label="Payouts out" value={<Money amount={t.flows.payouts} />} />
            <Kpi label="Wallet WD out" value={<Money amount={t.flows.withdrawals} />} />
            <Kpi label="Owner draws" value={<Money amount={t.flows.ownerDraws} />} />
          </KpiGrid>
        </Section>
      </div>

      <Section title="Revenue mix (gross)">
        <KpiGrid cols={4}>
          <Kpi label="Subscriptions" value={<Money amount={t.revenue.subscriptionsGross} />} />
          <Kpi label="Passes" value={<Money amount={t.revenue.passesGross} />} />
          <Kpi label="Post unlocks" value={<Money amount={t.revenue.unlocksGross} />} />
          <Kpi label="Platform take" value={<Money amount={t.feesEarned} />} tone="pos" />
        </KpiGrid>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Publications">
          <KpiGrid cols={3}>
            <Kpi label="Total" value={<Num value={t.publications.total} />} sub={`${t.publications.active} active`} />
            <Kpi label="Pending review" value={<Num value={t.publications.pendingReview} />} tone={t.publications.pendingReview ? "warn" : undefined} />
            <Kpi label="Active subs" value={<Num value={t.subscriptions.active} />} sub={t.subscriptions.pastDue ? `${t.subscriptions.pastDue} past due` : undefined} />
          </KpiGrid>
        </Section>
        <Section title="Recurring revenue">
          <KpiGrid cols={3}>
            <Kpi label="MRR" value={<Money amount={t.subscriptions.mrr} />} tone="pos" />
            <Kpi label="Active subscriptions" value={<Num value={t.subscriptions.active} />} />
            <Kpi label="Past due" value={<Num value={t.subscriptions.pastDue} />} tone={t.subscriptions.pastDue ? "warn" : undefined} />
          </KpiGrid>
        </Section>
      </div>

      {canWrite && (
        <Section title="Withdraw firm funds (fee revenue + operating capital)">
          <FirmWithdrawForm info={withdrawable} />
        </Section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Top creators (net raised)">
          <PlayerList rows={topCreators} metric="raised" />
        </Section>
        <Section title="Top supporters (net spent)">
          <PlayerList rows={topSupporters} metric="supported" />
        </Section>
      </div>
    </>
  );
}

function PlayerList({ rows, metric }: { rows: DirectoryRow[]; metric: "raised" | "supported" }) {
  if (rows.length === 0) return <AdminEmpty>None.</AdminEmpty>;
  return (
    <ul className="space-y-1.5">
      {rows.map((p) => (
        <li key={p.id} className="flex items-center gap-2 text-sm">
          <McHead uuid={p.uuid} name={p.name} size={16} />
          <span className="flex-1 truncate">{p.name}</span>
          <Money amount={metric === "raised" ? p.raised : p.supported} className="shrink-0" />
        </li>
      ))}
    </ul>
  );
}
