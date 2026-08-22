import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { reconcile } from "@/lib/reconcile";
import { getAdminOverview } from "@/lib/reports";
import { getTrends } from "@/lib/admin/trends";
import { getEngagementTrends } from "@/lib/analytics";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money, toMoneyString, group } from "@/lib/money";
import { Kpi, KpiGrid, Section, Money, Num, Pill, Bars, statusTone, AdminEmpty } from "@/components/admin/ui";
import { SweepUnattributedForm, RetryWithdrawalsForm } from "@/components/admin/forms";
import { formatAdminDate } from "@/lib/admin-format";

export const dynamic = "force-dynamic";

export default async function AdminOverview() {
  const me = await requireArea("overview");
  const canWrite = can(me.role, "overview", "write");
  const [overview, grouped, payouts, trends, engagement] = await Promise.all([
    getAdminOverview(),
    prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } }),
    prisma.publicationPayout.findMany({ orderBy: { createdAt: "desc" }, take: 10, include: { publication: { select: { title: true } } } }),
    getTrends(30),
    getEngagementTrends(30),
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
            <div className="text-[0.6rem] adm-faint mt-2 adm-num">checked {formatAdminDate(recon.checkedAt, "datetime")}Z</div>
          </>
        ) : null}
      </Section>

      <KpiGrid cols={6}>
        <Kpi label="Operating" value={<Money amount={bal("OPERATING")} />} />
        <Kpi label="Fees (undrawn)" value={<Money amount={bal("FEE")} />} />
        <Kpi label="Publication escrow" value={<Money amount={bal("PUBLICATION")} />} />
        <Kpi label="Wallets" value={<Money amount={bal("USER")} />} />
        <Kpi label="Unattributed" value={<Money amount={bal("UNATTRIBUTED")} />} tone={money(bal("UNATTRIBUTED")).gt(0) ? "warn" : undefined} />
        <Kpi label="External (mirror)" value={<Money amount={bal("EXTERNAL")} />} />
      </KpiGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Last 24 hours">
          <KpiGrid cols={4}>
            <Kpi label="Deposits" value={<Money amount={overview.last24h.deposits} />} />
            <Kpi label="Revenue" value={<Money amount={overview.last24h.revenue} />} />
            <Kpi label="Payouts" value={<Money amount={overview.last24h.payouts} />} />
            <Kpi label="Fees" value={<Money amount={overview.last24h.fees} />} tone="pos" />
          </KpiGrid>
        </Section>
        <Section title="Operational">
          <KpiGrid cols={4}>
            <Kpi label="Users" value={<Num value={overview.players.total} />} sub={`${overview.players.linked} linked`} />
            <Kpi label="Active pubs" value={<Num value={overview.publications.active} />} sub={`${overview.publications.total} total`} />
            <Kpi label="Active subs" value={<Num value={overview.subscriptions.active} />} sub={overview.subscriptions.pastDue ? `${overview.subscriptions.pastDue} past due` : undefined} tone={overview.subscriptions.pastDue ? "warn" : undefined} />
            <Kpi label="Outflows to action" value={<Num value={toAction} />} tone={overview.withdrawals.needsReconcile ? "neg" : toAction ? "warn" : undefined} sub={overview.withdrawals.needsReconcile ? `${overview.withdrawals.needsReconcile} need reconcile` : undefined} />
          </KpiGrid>
        </Section>
      </div>

      <Section title="Trends · 30 days">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <TrendCard label="Deposits" days={trends.days} values={trends.deposits} money />
          <TrendCard label="Revenue" days={trends.days} values={trends.revenue} money />
          <TrendCard label="Payouts" days={trends.days} values={trends.payouts} money tone="neg" />
          <TrendCard label="Fees" days={trends.days} values={trends.fees} money tone="pos" />
        </div>
      </Section>

      <Section title="Engagement · 30 days">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <TrendCard label="Views" days={engagement.days} values={engagement.views} />
          <TrendCard label="Likes" days={engagement.days} values={engagement.likes} />
          <TrendCard label="Comments" days={engagement.days} values={engagement.comments} />
          <TrendCard label="Posts published" days={engagement.days} values={engagement.posts} tone="pos" />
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
              <span className="adm-num">{overview.ingest.lastPolledAt ? formatAdminDate(overview.ingest.lastPolledAt, "datetime") : "-"}</span>
            </Row>
            <Row k="Cursor">
              <span className="adm-num adm-dim">{overview.ingest.cursor ?? "-"}</span>
            </Row>
          </dl>
        </Section>
      </div>

      <Section title="Recent payouts">
        {payouts.length === 0 ? (
          <AdminEmpty>None.</AdminEmpty>
        ) : (
          <table className="adm-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Publication</th>
                <th>To</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {payouts.map((p) => (
                <tr key={p.id}>
                  <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(p.createdAt, "minute")}</td>
                  <td className="truncate max-w-[16rem]">{p.publication.title}</td>
                  <td>{p.toName ?? p.toUuid.slice(0, 8)}</td>
                  <td className="num">
                    <Money amount={p.amount.toString()} />
                  </td>
                  <td>
                    <Pill tone={statusTone(p.status)}>{p.status}</Pill>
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
