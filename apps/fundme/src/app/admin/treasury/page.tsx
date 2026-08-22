import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getTreasuryReport } from "@/lib/treasury";
import { getFirmWithdrawable } from "@/lib/firm-withdrawals";
import { getPlayerDirectory, type DirectoryRow } from "@/lib/reports";
import { money } from "@/lib/money";
import { Kpi, KpiGrid, Section, Money, Num } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { FirmWithdrawForm } from "@/components/forms/firm-withdraw-form";

export const dynamic = "force-dynamic";

export default async function TreasuryPage() {
  const me = await requireArea("treasury");
  const canWrite = can(me.role, "treasury", "write");
  const [t, withdrawable, creators, backers] = await Promise.all([
    getTreasuryReport(),
    getFirmWithdrawable(),
    getPlayerDirectory({ sort: "raised", filter: "creators" }),
    getPlayerDirectory({ sort: "contributed" }),
  ]);

  const topCreators = creators.filter((p) => money(p.raised).gt(0)).slice(0, 8);
  const topBackers = backers.filter((p) => money(p.contributed).gt(0)).slice(0, 8);

  return (
    <>
      <KpiGrid cols={3}>
        <Kpi label="Net capital in" value={<Money amount={t.capital} />} sub={`${t.capitalInjected} in · ${t.capitalReturned} out`} />
        <Kpi label="Operating capital" value={<Money amount={t.operating} />} />
      </KpiGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Custodied for others">
          <KpiGrid cols={3}>
            <Kpi label="Campaign escrow" value={<Money amount={t.escrow} />} />
            <Kpi label="Wallet float" value={<Money amount={t.wallets} />} />
            <Kpi label="Unattributed" value={<Money amount={t.unattributed} />} tone={money(t.unattributed).gt(0) ? "warn" : undefined} />
          </KpiGrid>
        </Section>
        <Section title="Flows (lifetime)">
          <KpiGrid cols={3}>
            <Kpi label="Deposits in" value={<Money amount={t.flows.deposits} />} tone="pos" />
            <Kpi label="Contributions" value={<Money amount={t.flows.contributionsGross} />} sub={`${t.flows.contributionsNet} net`} />
            <Kpi label="Payouts out" value={<Money amount={t.flows.payouts} />} />
            <Kpi label="Wallet WD out" value={<Money amount={t.flows.withdrawals} />} />
            <Kpi label="Owner draws" value={<Money amount={t.flows.ownerDraws} />} />
          </KpiGrid>
        </Section>
      </div>

      <Section title="Campaigns">
        <KpiGrid cols={3}>
          <Kpi label="Total campaigns" value={<Num value={t.campaigns.total} />} sub={`${t.campaigns.active} active`} />
          <Kpi label="Raised (gross)" value={<Money amount={t.campaigns.raisedGross} />} />
          <Kpi label="Raised (net)" value={<Money amount={t.campaigns.raisedNet} />} />
        </KpiGrid>
      </Section>

      {canWrite && (
        <Section title="Withdraw firm funds (operating capital)">
          <FirmWithdrawForm info={withdrawable} />
        </Section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Top creators (net raised)">
          <PlayerList rows={topCreators} metric="raised" />
        </Section>
        <Section title="Top backers (contributed)">
          <PlayerList rows={topBackers} metric="contributed" />
        </Section>
      </div>
    </>
  );
}

function PlayerList({ rows, metric }: { rows: DirectoryRow[]; metric: "raised" | "contributed" }) {
  if (rows.length === 0) return <p className="text-xs adm-dim">None.</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((p) => (
        <li key={p.id} className="flex items-center gap-2 text-sm">
          <McHead uuid={p.uuid} name={p.name} size={16} />
          <span className="flex-1 truncate">{p.name}</span>
          <Money amount={metric === "raised" ? p.raised : p.contributed} className="shrink-0" />
        </li>
      ))}
    </ul>
  );
}
