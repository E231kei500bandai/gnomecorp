import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { formatMoney, money, Decimal } from "@/lib/money";
import { fromDb } from "@/lib/ads/money";
import { sizeKey } from "@/lib/ads/placements";
import { getAccountFunding } from "@/lib/ads/accounts";
import {
  SubmitCampaignForm,
  PauseCampaignForm,
  CloseCampaignForm,
  DeleteCampaignForm,
} from "../campaign-actions";
import { PageShell, PageHeader, Card, Stat, Money, StatusBadge, BackLink } from "@/components/ui";
import { Section } from "@/components/admin/ui";

export const metadata = { title: "Campaign · GnomeBeacon" };
export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;
const LEDGER_PAGE = 25;

function dayLabel(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dateTimeStr(d: Date): string {
  return d.toISOString().slice(0, 16).replace("T", " ");
}

function since(d: Date): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export default async function CampaignDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ campaignId: string }>;
  searchParams: Promise<{ lpage?: string }>;
}) {
  const user = await requireUser();
  const { campaignId } = await params;
  const sp = await searchParams;

  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { discordId: true } });
  const identity = me?.discordId
    ? await prisma.identity.findUnique({ where: { discordId: me.discordId } })
    : null;

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: {
      account: true,
      publisher: { select: { slug: true, name: true, status: true, listedForCampaigns: true } },
      creatives: {
        orderBy: { createdAt: "desc" },
        select: { id: true, status: true, width: true, height: true, reviewNote: true },
      },
    },
  });
  if (!campaign) notFound();
  const isOwner = !!identity && campaign.account.identityId === identity.id;
  // Admins may open any campaign from the admin roster (read only); every mutating
  // action below stays owner-gated, both here and in the server actions.
  const adminView = !isOwner && isSiteAdmin(user.role);
  if (!isOwner && !adminView) notFound();

  // Impressions / clicks / spend from the AdStatDay rollups (billed views).
  const rollup = await prisma.adStatDay.aggregate({
    where: { campaignId: campaign.id },
    _sum: { impressions: true, clicks: true },
  });
  const impressions = rollup._sum.impressions ?? 0;
  const clicks = rollup._sum.clicks ?? 0;
  const ctr = impressions > 0 ? `${((clicks / impressions) * 100).toFixed(1)}%` : "-";

  const total = fromDb(campaign.totalBudget);
  const spent = fromDb(campaign.spentTotal);
  const pct = total.gt(0) ? Math.min(100, spent.div(total).times(100).round().toNumber()) : 0;
  const isFunded = ["PENDING_REVIEW", "ACTIVE", "PAUSED"].includes(campaign.status);
  const remaining = total.minus(spent);
  const locked = isFunded && remaining.gt(0) ? remaining : money(0);

  // Last 14 days of per-day, per-zone delivery from the permanent rollups.
  const days: string[] = [];
  for (let i = 13; i >= 0; i--) days.push(new Date(Date.now() - i * DAY_MS).toISOString().slice(0, 10));
  const dayRows = await prisma.adStatDay.findMany({
    where: { campaignId: campaign.id, day: { gte: days[0] } },
    select: { day: true, zone: true, impressions: true, clicks: true, spend: true },
  });

  // Resolve targeted ad-unit ids to their display names (empty = all placements).
  const zoneRows = await prisma.zone.findMany({
    where: { publisherId: campaign.publisherId },
    select: { id: true, name: true, status: true },
  });
  const zoneName = new Map(zoneRows.map((z) => [z.id, z.name]));
  const targetedZones =
    campaign.zones.length === 0
      ? ["All placements"]
      : campaign.zones.map((id) => zoneName.get(id) ?? id);

  const perZone = new Map<string, Map<string, number>>();
  const perDay = new Map<string, { impressions: number; clicks: number; spend: Decimal }>();
  for (const r of dayRows) {
    let z = perZone.get(r.zone);
    if (!z) perZone.set(r.zone, (z = new Map()));
    z.set(r.day, (z.get(r.day) ?? 0) + r.impressions);
    const d = perDay.get(r.day) ?? { impressions: 0, clicks: 0, spend: money(0) };
    d.impressions += r.impressions;
    d.clicks += r.clicks;
    d.spend = d.spend.plus(fromDb(r.spend));
    perDay.set(r.day, d);
  }
  const activeDays = days.filter((d) => perDay.has(d)).reverse();

  const daypart =
    campaign.daypartStart !== null && campaign.daypartEnd !== null
      ? `${dayLabel(campaign.daypartStart)} to ${dayLabel(campaign.daypartEnd)} (viewer local)`
      : "All day";

  const schedule =
    campaign.startAt && campaign.endAt
      ? `${dateStr(campaign.startAt)} to ${dateStr(campaign.endAt)} (UTC)`
      : campaign.startAt
        ? `From ${dateStr(campaign.startAt)} (UTC)`
        : campaign.endAt
          ? `Until ${dateStr(campaign.endAt)} (UTC)`
          : "Until the budget is spent";

  // Same gating as the dashboard: the Submit button only renders when it can succeed,
  // with the blocking reason shown inline instead.
  let submitBlock: string | null = null;
  const submittable = isOwner && (campaign.status === "DRAFT" || campaign.status === "REJECTED");
  if (submittable) {
    if (campaign.creatives.length === 0) {
      submitBlock = "Upload a banner to submit.";
    } else if (campaign.publisher.status !== "ACTIVE" || !campaign.publisher.listedForCampaigns) {
      submitBlock = "This site is not taking new campaigns right now.";
    } else {
      const funding = await getAccountFunding(campaign.accountId);
      if (funding.available.lt(total)) {
        submitBlock = `Add $${formatMoney(total.minus(funding.available))} credit to submit.`;
      }
    }
  }

  // Account activity: the owning account's ledger + withdrawal history.
  const lpage = Math.max(1, Number(sp.lpage) || 1);
  const [ledgerCount, ledger, withdrawals] = await Promise.all([
    prisma.adLedgerEntry.count({ where: { accountId: campaign.accountId } }),
    prisma.adLedgerEntry.findMany({
      where: { accountId: campaign.accountId },
      orderBy: { createdAt: "desc" },
      skip: (lpage - 1) * LEDGER_PAGE,
      take: LEDGER_PAGE,
    }),
    prisma.adWithdrawal.findMany({
      where: { accountId: campaign.accountId },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  return (
    <PageShell width="office">
      <BackLink href={adminView ? "/admin/ads/campaigns" : "/ads"}>Campaigns</BackLink>

      <PageHeader
        title={campaign.name}
        subtitle={
          <>
            on {campaign.publisher.name} · created {dateStr(campaign.createdAt)}
            {adminView ? " · admin view, read only" : ""}
          </>
        }
        action={<StatusBadge status={campaign.status} />}
      />

      {campaign.holdReason && (
        <Card className="text-sm text-[color:var(--gf-danger)]">
          {campaign.status === "REJECTED" ? "Rejected: " : "On hold: "}
          {campaign.holdReason}
        </Card>
      )}
      {campaign.status === "PENDING_REVIEW" && (
        <Card className="text-sm text-[color:var(--gf-muted)]">
          In review for {since(campaign.updatedAt)}. Usually reviewed within a day.
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="gf-card p-4">
          <div className="text-xs text-[color:var(--gf-muted)]">Spent / budget</div>
          <div className="mt-0.5 text-2xl font-semibold">
            <Money amount={spent.toFixed(2)} /> <span className="text-[color:var(--gf-faint)]">/</span>{" "}
            <Money amount={total.toFixed(2)} />
          </div>
          <div className="gf-progress mt-2">
            <div className="gf-progress-bar" style={{ width: `${pct}%` }} />
          </div>
          {locked.gt(0) && (
            <div className="mt-1 text-[11px] text-[color:var(--gf-faint)]">
              <Money amount={locked.toFixed(2)} /> locked until it finishes or you close it
            </div>
          )}
        </div>
        <Stat label="Impressions" value={impressions.toLocaleString()} sub="billed views" />
        <Stat label="Clicks" value={clicks.toLocaleString()} sub="landing page visits" />
        <Stat label="CTR" value={ctr} tone="primary" sub="clicks / impressions" />
      </div>

      <Section title="Last 14 days" bare>
        {dayRows.length === 0 ? (
          <Card className="text-sm text-[color:var(--gf-muted)]">No delivery in the last 14 days.</Card>
        ) : (
          <Card className="flex flex-col gap-4">
            {[...perZone.entries()].map(([zone, byDay]) => (
              <div key={zone}>
                <div className="mb-1 flex items-center justify-between text-xs text-[color:var(--gf-muted)]">
                  <span>{zoneName.get(zone) ?? zone}</span>
                  <span>{days.reduce((n, d) => n + (byDay.get(d) ?? 0), 0).toLocaleString()} impressions</span>
                </div>
                <TrendBars data={days.map((d) => ({ label: d, value: byDay.get(d) ?? 0 }))} />
              </div>
            ))}
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[color:var(--gf-muted)]">
                  <th className="py-1 font-medium">Day</th>
                  <th className="py-1 text-right font-medium">Impressions</th>
                  <th className="py-1 text-right font-medium">Clicks</th>
                  <th className="py-1 text-right font-medium">CTR</th>
                  <th className="py-1 text-right font-medium">Spend</th>
                </tr>
              </thead>
              <tbody>
                {activeDays.map((d) => {
                  const row = perDay.get(d)!;
                  return (
                    <tr key={d} className="border-t border-[color:var(--gf-border)]">
                      <td className="py-1.5">{d}</td>
                      <td className="py-1.5 text-right">{row.impressions.toLocaleString()}</td>
                      <td className="py-1.5 text-right">{row.clicks.toLocaleString()}</td>
                      <td className="py-1.5 text-right">
                        {row.impressions > 0 ? `${((row.clicks / row.impressions) * 100).toFixed(1)}%` : "-"}
                      </td>
                      <td className="py-1.5 text-right">
                        <Money amount={row.spend.toFixed(2)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </Section>

      <Section title="Creatives" bare>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {campaign.creatives.length === 0 ? (
            <Card className="text-sm text-[color:var(--gf-muted)]">No banners uploaded yet.</Card>
          ) : (
            campaign.creatives.map((cr) => (
              <Card key={cr.id} className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-sm font-medium">
                    {cr.width}x{cr.height}
                    <span className="ml-2 text-xs text-[color:var(--gf-muted)]">{sizeLabel(cr.width, cr.height)}</span>
                  </div>
                  <StatusBadge status={cr.status} label={cr.status === "PENDING" ? "in review" : undefined} />
                </div>
                <div className="gf-inset flex items-center justify-center overflow-hidden p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/ads/asset/${cr.id}`}
                    alt={`${cr.width}x${cr.height} banner`}
                    width={cr.width}
                    height={cr.height}
                    className="h-auto max-w-full"
                  />
                </div>
                {cr.reviewNote && (
                  <p className="text-xs text-[color:var(--gf-danger)]">Reject reason: {cr.reviewNote}</p>
                )}
              </Card>
            ))
          )}
        </div>
      </Section>

      <Section title="Setup" bare>
        <Card className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Max bid" value={<><Money amount={String(campaign.maxBid)} /> / view</>} />
          <Field label="Total budget" value={<Money amount={total.toFixed(2)} />} />
          <Field
            label="Daily cap"
            value={campaign.dailyBudget ? <Money amount={String(campaign.dailyBudget)} /> : "None"}
          />
          <Field label="Runs" value={schedule} />
          <Field label="Placements" value={targetedZones.join(" · ")} />
          <Field label="Dayparting" value={daypart} />
          <Field label="Frequency cap" value={`${campaign.freqCapDaily} per viewer per day`} />
          <Field
            label="Landing URL"
            value={
              <a href={campaign.landingUrl} target="_blank" rel="noopener noreferrer nofollow" className="gf-link break-all">
                {campaign.landingUrl}
              </a>
            }
          />
        </Card>
      </Section>

      {isOwner && (
        <div className="flex flex-wrap items-center gap-2">
          {campaign.status !== "COMPLETED" && (
            <Link href={`/ads/${campaign.id}/edit`} className="gf-btn gf-btn-sm">
              Edit
            </Link>
          )}
          {submittable &&
            (submitBlock ? (
              <span className="gf-badge gf-badge-warn">{submitBlock}</span>
            ) : (
              <SubmitCampaignForm id={campaign.id} />
            ))}
          {campaign.status === "ACTIVE" && <PauseCampaignForm id={campaign.id} pause />}
          {campaign.status === "PAUSED" && !campaign.adminHold && <PauseCampaignForm id={campaign.id} pause={false} />}
          {campaign.status === "DRAFT" ? (
            <DeleteCampaignForm id={campaign.id} name={campaign.name} className="ml-auto" />
          ) : (
            campaign.status !== "COMPLETED" && (
              <CloseCampaignForm
                id={campaign.id}
                className="ml-auto"
                confirm={
                  locked.gt(0)
                    ? `Close "${campaign.name}"? It stops running and $${formatMoney(locked)} of locked budget is released back to your balance.`
                    : `Close "${campaign.name}"? It will stop running.`
                }
              />
            )
          )}
        </div>
      )}

      <Section
        title="Account activity"
        bare
        action={
          isOwner ? (
            <Link href="/wallet" className="text-xs text-[color:var(--gf-primary)] hover:underline">
              Withdraw on your wallet
            </Link>
          ) : undefined
        }
      >
        {withdrawals.length > 0 && (
          <Card className="p-0">
            <ul className="flex flex-col divide-y divide-[color:var(--gf-border)]">
              {withdrawals.map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="text-[color:var(--gf-text)]">Withdrawal</span>
                    <span className="ml-2 text-xs text-[color:var(--gf-muted)]">{dateTimeStr(w.createdAt)}</span>
                    {w.status === "FAILED" && (
                      <span className="ml-2 text-xs text-[color:var(--gf-muted)]">refunded to your balance</span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="font-medium text-[color:var(--gf-text)]">
                      <Money amount={String(w.amount)} />
                    </span>
                    <StatusBadge status={w.status} />
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {ledger.length === 0 ? (
          <Card className="text-sm text-[color:var(--gf-muted)]">No account activity yet.</Card>
        ) : (
          <Card className="p-0">
            <ul className="flex flex-col divide-y divide-[color:var(--gf-border)]">
              {ledger.map((e) => {
                const amt = fromDb(e.amount);
                const neg = amt.lt(0);
                return (
                  <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="text-[color:var(--gf-text)]">{ledgerLabel(e.kind, e.ref)}</span>
                      <span className="ml-2 text-xs text-[color:var(--gf-muted)]">{dateTimeStr(e.createdAt)}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <span className={`font-medium ${neg ? "text-[color:var(--gf-danger)]" : "text-[color:var(--gf-primary)]"}`}>
                        {neg ? "-" : "+"}
                        <Money amount={amt.abs().toFixed(2)} />
                      </span>
                      <span className="text-xs text-[color:var(--gf-muted)]">
                        balance <Money amount={String(e.balanceAfter)} className="text-xs" />
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
        {(lpage > 1 || ledgerCount > lpage * LEDGER_PAGE) && (
          <div className="flex items-center justify-between text-xs text-[color:var(--gf-muted)]">
            {lpage > 1 ? (
              <Link href={`/ads/${campaign.id}?lpage=${lpage - 1}`} className="gf-link">
                Newer
              </Link>
            ) : (
              <span />
            )}
            <span>
              {(lpage - 1) * LEDGER_PAGE + 1}-{Math.min(ledgerCount, lpage * LEDGER_PAGE)} of {ledgerCount}
            </span>
            {ledgerCount > lpage * LEDGER_PAGE ? (
              <Link href={`/ads/${campaign.id}?lpage=${lpage + 1}`} className="gf-link">
                Older
              </Link>
            ) : (
              <span />
            )}
          </div>
        )}
      </Section>
    </PageShell>
  );
}

function ledgerLabel(kind: string, ref: string | null): string {
  if (ref === "withdrawal") return "Withdrawal";
  if (ref === "withdrawal-refund") return "Withdrawal refund";
  if (kind === "DEPOSIT") return "Deposit";
  if (kind === "SPEND") return "Ad spend";
  if (kind === "REFUND") return "Refund";
  return "Adjustment";
}

function sizeLabel(width: number, height: number): string {
  const k = sizeKey(width, height);
  return k === "728x90" ? "Desktop leaderboard" : k === "300x250" ? "Mobile rectangle" : "";
}

function TrendBars({ data, height = 48 }: { data: { label: string; value: number }[]; height?: number }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex items-end gap-px" style={{ height }}>
      {data.map((d, i) => (
        <div
          key={i}
          className="min-w-px flex-1"
          title={`${d.label}: ${d.value.toLocaleString()}`}
          style={{
            height: `${(d.value / max) * 100}%`,
            minHeight: d.value > 0 ? 2 : 0,
            background: "var(--gf-primary)",
            opacity: 0.85,
          }}
        />
      ))}
    </div>
  );
}

function Field({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div>
      <div className="gf-label">{label}</div>
      <div className="mt-0.5 text-sm">{value}</div>
    </div>
  );
}
