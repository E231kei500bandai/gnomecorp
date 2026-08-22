import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { reconcile } from "@/lib/reconcile";
import { getAdminOverview } from "@/lib/reports";
import { getTrends, getActivityTrends } from "@/lib/admin-analytics";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money, toMoneyString } from "@/lib/money";
import { Kpi, KpiGrid, Section, Money, Num, Pill, Bars, group } from "@/components/admin/ui";
import { SweepUnattributedForm, RetryWithdrawalsForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";

export default async function AdminOverview() {
  const me = await requireArea("overview");
  const canWrite = can(me.role, "overview", "write");
  const [overview, grouped, payouts, trends, activity] = await Promise.all([
    getAdminOverview(),
    prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } }),
    prisma.campaignPayout.findMany({ orderBy: { createdAt: "desc" }, take: 10, include: { campaign: { select: { title: true } } } }),
    getTrends(30),
    getActivityTrends(30),
  ]);

  let recon: Awaited<ReturnType<typeof reconcile>> | null = null;
  let reconErr: string | null = null;
  try {
    recon = await reconcile();
  } catch (e) {
    reconErr = e instanceof Error ? e.message : String(e);
  }

  const bal = (t: string) => toMoneyString(money((grouped.find((g) => g.type === t)?._sum.balance ?? 0).toString()));
  const toAction = overview.withdrawals.pending + overview.withdrawals.needsReconcile;

  return (
    <>
      <Section
        title="Reconciliation"
        right={reconErr ? <Pill tone="warn">unavailable</Pill> : recon ? <Pill tone={recon.ok ? "pos" : "neg"}>{recon.ok ? "balanced" : "drift"}</Pill> : null}
      >
        {reconErr ? (
          <p className="adm-neg text-xs">Treasury API: {reconErr}</p>
        ) : recon ? (
          <>
            <KpiGrid cols={4}>
              <Kpi label={`Treasury #${env.firmAccountId()}`} value={<Money amount={recon.realFirmBalance} />} />
              <Kpi label="Internal claims" value={<Money amount={recon.internalClaims} />} />
              <Kpi label="In-flight" value={<Money amount={recon.inFlightWithdrawals} />} />
              <Kpi label="Drift" value={<Money amount={recon.drift} />} tone={recon.ok ? undefined : "neg"} />
            </KpiGrid>
            <div className="text-[0.6rem] adm-faint mt-2 adm-num">checked {new Date(recon.checkedAt).toISOString().replace("T", " ").slice(0, 19)}Z</div>
          </>
        ) : null}
      </Section>

      <KpiGrid cols={5}>
        <Kpi label="Operating" value={<Money amount={bal("OPERATING")} />} />
        <Kpi label="Campaign escrow" value={<Money amount={bal("CAMPAIGN")} />} />
        <Kpi label="Wallets" value={<Money amount={bal("USER")} />} />
        <Kpi label="Unattributed" value={<Money amount={bal("UNATTRIBUTED")} />} tone={money(bal("UNATTRIBUTED")).gt(0) ? "warn" : undefined} />
        <Kpi label="External (mirror)" value={<Money amount={bal("EXTERNAL")} />} />
      </KpiGrid>

      <Section title="Community">
        <KpiGrid cols={5}>
          <Kpi label="Total users" value={<Num value={overview.players.total} />} sub={overview.players.newWeek ? `+${overview.players.newWeek} this week` : undefined} />
          <Kpi label="Linked" value={<Num value={overview.players.linked} />} sub="Minecraft verified" />
          <Kpi label="Creators" value={<Num value={overview.players.creators} />} sub="own a campaign" />
          <Kpi label="Contributors" value={<Num value={overview.players.contributors} />} sub="have backed" />
          <Kpi label="Suspended" value={<Num value={overview.players.suspended} />} tone={overview.players.suspended ? "warn" : undefined} />
        </KpiGrid>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Last 24 hours">
          <KpiGrid cols={3}>
            <Kpi label="Deposits" value={<Money amount={overview.last24h.deposits} />} />
            <Kpi label="Contributions" value={<Money amount={overview.last24h.contributions} />} />
            <Kpi label="Payouts" value={<Money amount={overview.last24h.payouts} />} />
          </KpiGrid>
        </Section>
        <Section title="Operational">
          <KpiGrid cols={3}>
            <Kpi label="Active campaigns" value={<Num value={overview.campaigns.active} />} sub={`${overview.campaigns.total} total`} />
            <Kpi label="Pending review" value={<Num value={overview.campaigns.pendingReview} />} tone={overview.campaigns.pendingReview ? "warn" : undefined} />
            <Kpi label="Outflows to action" value={<Num value={toAction} />} tone={overview.withdrawals.needsReconcile ? "neg" : toAction ? "warn" : undefined} sub={overview.withdrawals.needsReconcile ? `${overview.withdrawals.needsReconcile} need reconcile` : undefined} />
          </KpiGrid>
        </Section>
      </div>

      <Section title="Trends · 30 days">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TrendCard label="Deposits" days={trends.days} values={trends.deposits} money />
          <TrendCard label="Contributions" days={trends.days} values={trends.contributions} money />
          <TrendCard label="Payouts" days={trends.days} values={trends.payouts} money tone="neg" />
        </div>
      </Section>

      <Section title="Community · 30 days">
        <div className="grid gap-4 sm:grid-cols-3">
          <TrendCard label="New users" days={activity.days} values={activity.signups} tone="pos" />
          <TrendCard label="New campaigns" days={activity.days} values={activity.campaigns} />
          <TrendCard label="New contributions" days={activity.days} values={activity.contributions} />
        </div>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Operations">
          {canWrite ? (
            <div className="space-y-2.5">
              <SweepUnattributedForm />
              <RetryWithdrawalsForm />
            </div>
          ) : (
            <p className="text-xs adm-dim">View only. Your role can&apos;t run operations.</p>
          )}
        </Section>
        <Section title="Ingest">
          <dl className="grid grid-cols-3 gap-y-2 text-xs">
            <Row k="Worker">
              <Pill tone={overview.ingest.stale ? "neg" : "pos"}>{overview.ingest.stale ? "stale" : "live"}</Pill>
            </Row>
            <Row k="Last poll">
              <span className="adm-num">{overview.ingest.lastPolledAt ? new Date(overview.ingest.lastPolledAt).toLocaleTimeString() : "-"}</span>
            </Row>
            <Row k="Cursor">
              <span className="adm-num adm-dim">{overview.ingest.cursor ?? "-"}</span>
            </Row>
          </dl>
        </Section>
      </div>

      <Section title="Recent payouts">
        {payouts.length === 0 ? (
          <p className="text-xs adm-dim">None.</p>
        ) : (
          <table className="adm-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Campaign</th>
                <th>To</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {payouts.map((p) => (
                <tr key={p.id}>
                  <td className="adm-num adm-dim whitespace-nowrap">{new Date(p.createdAt).toISOString().replace("T", " ").slice(5, 16)}</td>
                  <td className="truncate max-w-[16rem]">{p.campaign.title}</td>
                  <td>{p.toName ?? (p.toUuid ? p.toUuid.slice(0, 8) : p.toAccountId != null ? `account #${p.toAccountId}` : "-")}</td>
                  <td className="num">
                    <Money amount={p.amount.toString()} />
                  </td>
                  <td>
                    <Pill tone={p.status === "SENT" ? "pos" : p.status === "FAILED" ? "neg" : "warn"}>{p.status}</Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="adm-faint col-span-1 self-center">{k}</dt>
      <dd className="col-span-2">{children}</dd>
    </>
  );
}

function TrendCard({
  label,
  days,
  values,
  money: isMoney,
  tone,
}: {
  label: string;
  days: string[];
  values: number[];
  money?: boolean;
  tone?: "pos" | "neg" | "accent";
}) {
  const total = values.reduce((a, b) => a + b, 0);
  const data = values.map((v, i) => ({ label: days[i], value: v, title: `${days[i]}: ${isMoney ? "$" + group(v.toFixed(2)) : group(v)}` }));
  return (
    <div className="adm-card p-3">
      <div className="flex items-baseline justify-between">
        <span className="adm-kpi-label">{label}</span>
        <span className="adm-num text-sm">{isMoney ? "$" + group(total.toFixed(2)) : group(total)}</span>
      </div>
      <div className="mt-2">
        <Bars data={data} height={44} tone={tone ?? "accent"} />
      </div>
    </div>
  );
}
