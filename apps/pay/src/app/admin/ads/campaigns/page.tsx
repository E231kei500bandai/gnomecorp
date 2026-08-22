import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money, Decimal } from "@/lib/money";
import { fromDb } from "@/lib/ads/money";
import { dayKeyInTz } from "@/lib/ads/daykey";
import { selectOptions } from "@/lib/admin-format";
import { Section, Kpi, KpiGrid, Pill, StatusPill, AdminEmpty, Money, TableWrap, Pagination, AutoSubmitSelect } from "@/components/admin/ui";
import { CampaignRowControls } from "./campaign-controls";
import type { CampaignStatus } from "@/generated/prisma/enums";

export const metadata = { title: "Campaigns · GnomeBeacon" };
export const dynamic = "force-dynamic";

const BASE = "/admin/ads/campaigns";
const PAGE_SIZE = 50;
// The roster's default view: everything that holds a budget lock and could serve.
const LIVE_STATES = ["ACTIVE", "PAUSED"] as const;
const ALL_STATUSES = ["ACTIVE", "PAUSED", "PENDING_REVIEW", "DRAFT", "REJECTED", "COMPLETED"] as const;
// The whole filtered set is loaded (capped) so blockers, KPIs and the attention sort
// stay whole-roster accurate; paging slices afterwards. Fine at this network's scale.
const FETCH_CAP = 500;

type Blocker = { label: string; tone: "neg" | "warn" };

export default async function AdminCampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  await requireArea("ads");
  const sp = await searchParams;
  const statusFilter = (ALL_STATUSES as readonly string[]).includes(sp.status ?? "") || sp.status === "hold" ? sp.status! : "";

  const where =
    statusFilter === ""
      ? { status: { in: [...LIVE_STATES] as CampaignStatus[] } }
      : statusFilter === "hold"
        ? { adminHold: true }
        : { status: statusFilter as CampaignStatus };

  const campaigns = await prisma.campaign.findMany({
    where,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: FETCH_CAP,
    include: {
      publisher: { select: { name: true, status: true, listedForCampaigns: true } },
      creatives: { select: { status: true } },
    },
  });

  const ids = campaigns.map((c) => c.id);
  const accountIds = [...new Set(campaigns.map((c) => c.accountId))];

  // Delivery rollups (all-time) per campaign, advertiser accounts, and owner names:
  // three bounded lookups, no per-row queries.
  const [stats, accounts] = await Promise.all([
    ids.length
      ? prisma.adStatDay.groupBy({
          by: ["campaignId"],
          where: { campaignId: { in: ids } },
          _sum: { impressions: true, clicks: true, spend: true },
        })
      : [],
    prisma.adAccount.findMany({
      where: { id: { in: accountIds } },
      select: { id: true, identityId: true, balance: true, unflushedSpend: true, status: true },
    }),
  ]);

  const identityIds = [...new Set(accounts.map((a) => a.identityId))];
  const identities = identityIds.length
    ? await prisma.identity.findMany({ where: { id: { in: identityIds } }, select: { id: true, mcName: true } })
    : [];

  const statBy = new Map(stats.map((s) => [s.campaignId, s._sum]));
  const acctBy = new Map(accounts.map((a) => [a.id, a]));
  const ownerBy = new Map(identities.map((i) => [i.id, i.mcName]));

  const minPrice = money(env.adsMinPrice());
  const todayKey = dayKeyInTz(env.adsDayTz(), new Date());
  const now = new Date();

  const rows = campaigns.map((c) => {
    const acct = acctBy.get(c.accountId);
    const sums = statBy.get(c.id);
    const impressions = sums?.impressions ?? 0;
    const clicks = sums?.clicks ?? 0;
    const spend = sums?.spend ? fromDb(sums.spend) : money(0);

    const totalBudget = fromDb(c.totalBudget);
    const remainingTotal = totalBudget.minus(fromDb(c.spentTotal));
    const dailyBudget = c.dailyBudget != null ? fromDb(c.dailyBudget) : null;
    // spentDay only counts once the campaign's stored dayKey matches today's key;
    // a stale key means the daily bucket has rolled over and effectively reset.
    const spentDayEff = c.dayKey === todayKey ? fromDb(c.spentDay) : money(0);
    const remainingDay = dailyBudget ? dailyBudget.minus(spentDayEff) : null;
    const usable = acct ? fromDb(acct.balance).minus(fromDb(acct.unflushedSpend)) : money(0);
    const approved = c.creatives.filter((x) => x.status === "APPROVED").length;

    // Why a campaign can't serve right now: the same gates the auction applies.
    const blockers: Blocker[] = [];
    if (c.adminHold) blockers.push({ label: "admin hold", tone: "neg" });
    if (acct?.status === "FROZEN") blockers.push({ label: "account frozen", tone: "neg" });
    if (usable.lt(minPrice)) blockers.push({ label: "account underfunded", tone: "neg" });
    if (remainingTotal.lt(minPrice)) blockers.push({ label: "budget spent", tone: "neg" });
    if (remainingDay && remainingDay.lt(minPrice)) blockers.push({ label: "daily cap reached", tone: "warn" });
    if (approved === 0) blockers.push({ label: "no approved creative", tone: "neg" });
    if (c.publisher.status !== "ACTIVE") blockers.push({ label: "publisher paused", tone: "neg" });
    if (c.startAt && c.startAt > now) blockers.push({ label: "scheduled", tone: "warn" });
    if (c.endAt && c.endAt <= now) blockers.push({ label: "ended", tone: "warn" });

    const serving = c.status === "ACTIVE" && blockers.length === 0;
    return { c, acct, impressions, clicks, spend, remainingTotal, totalBudget, dailyBudget, spentDayEff, usable, approved, blockers, serving };
  });

  // Ones that need attention first: live-but-stalled, then serving, then paused;
  // busiest first within each band.
  const rank = (r: (typeof rows)[number]) =>
    r.c.status === "ACTIVE" && !r.serving ? 0 : r.c.status === "ACTIVE" ? 1 : 2;
  rows.sort((a, b) => rank(a) - rank(b) || b.impressions - a.impressions);

  const activeCount = campaigns.filter((c) => c.status === "ACTIVE").length;
  const pausedCount = campaigns.filter((c) => c.status === "PAUSED").length;
  const heldCount = campaigns.filter((c) => c.adminHold).length;
  const notServing = rows.filter((r) => r.c.status === "ACTIVE" && !r.serving).length;
  const lockedTotal = rows.reduce<Decimal>((a, r) => (r.remainingTotal.gt(0) ? a.plus(r.remainingTotal) : a), money(0));

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, Number(sp.page ?? "1") || 1));
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pageSp = { status: statusFilter || undefined };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Live campaigns" bare>
        <KpiGrid cols={5}>
          <Kpi label="active" tone="pos" value={activeCount} />
          <Kpi label="paused" tone={pausedCount ? "warn" : undefined} value={pausedCount} />
          <Kpi label="admin hold" tone={heldCount ? "neg" : undefined} value={heldCount} />
          <Kpi label="not serving" tone={notServing ? "neg" : undefined} value={notServing} />
          <Kpi label="budget locked" value={<Money amount={lockedTotal.toFixed(2)} />} />
        </KpiGrid>
      </Section>

      <Section
        title="Campaigns"
        right={
          <form method="get">
            <AutoSubmitSelect
              name="status"
              defaultValue={statusFilter}
              aria-label="Status"
              options={selectOptions(["hold", ...ALL_STATUSES], "Active + paused", (v) =>
                v === "hold" ? "On admin hold" : v,
              )}
            />
          </form>
        }
        bare
      >
        {pageRows.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No campaigns match.</AdminEmpty>
          </div>
        ) : (
          <div className="adm-card">
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th>Owner</th>
                    <th>Publisher</th>
                    <th>Status</th>
                    <th className="num">Budget</th>
                    <th className="num">Today</th>
                    <th className="num">Delivery</th>
                    <th className="num">Creatives</th>
                    <th>Health</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => {
                    const c = r.c;
                    const ctr = r.impressions > 0 ? ((r.clicks / r.impressions) * 100).toFixed(1) + "%" : "-";
                    return (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/ads/${c.id}`} className="adm-link font-medium" title={c.id}>
                            {c.name}
                          </Link>
                          <div className="adm-faint font-mono text-xs" title={c.id}>
                            {c.id.slice(0, 8)}
                          </div>
                          {c.reviewNote && <div className="adm-dim text-xs">{c.reviewNote}</div>}
                        </td>
                        <td>
                          {r.acct ? (
                            <Link href={`/admin/ads/accounts/${r.acct.id}`} className="adm-link">
                              {ownerBy.get(r.acct.identityId) ?? "-"}
                            </Link>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td>
                          {c.publisher.name}
                          {!c.publisher.listedForCampaigns && <span className="adm-faint text-xs"> · unlisted</span>}
                        </td>
                        <td>
                          <StatusPill status={c.status} />
                        </td>
                        <td className="num">
                          <div>
                            <Money amount={fromDb(c.spentTotal).toFixed(2)} /> / <Money amount={r.totalBudget.toFixed(2)} />
                          </div>
                          <div className="adm-faint text-xs">
                            <Money amount={r.remainingTotal.toFixed(2)} /> left · <Money amount={fromDb(c.maxBid).toFixed(2)} />/view
                          </div>
                        </td>
                        <td className="num">
                          {r.dailyBudget ? (
                            <>
                              <Money amount={r.spentDayEff.toFixed(2)} /> / <Money amount={r.dailyBudget.toFixed(2)} />
                            </>
                          ) : (
                            <span className="adm-faint">no cap</span>
                          )}
                        </td>
                        <td className="num">
                          <div>{r.impressions.toLocaleString()} impr</div>
                          <div className="adm-faint text-xs">
                            {r.clicks.toLocaleString()} clk · {ctr}
                          </div>
                        </td>
                        <td className="num">
                          <span className={r.approved === 0 ? "adm-neg" : undefined}>
                            {r.approved}/{c.creatives.length}
                          </span>
                        </td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            {r.serving ? (
                              <Pill tone="pos">serving</Pill>
                            ) : r.blockers.length ? (
                              r.blockers.map((b) => (
                                <Pill key={b.label} tone={b.tone}>
                                  {b.label}
                                </Pill>
                              ))
                            ) : (
                              <span className="adm-faint">paused</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <CampaignRowControls
                            campaignId={c.id}
                            accountId={c.accountId}
                            status={c.status}
                            adminHold={c.adminHold}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
        <Pagination page={page} totalPages={totalPages} basePath={BASE} sp={pageSp} />
      </Section>
    </div>
  );
}
