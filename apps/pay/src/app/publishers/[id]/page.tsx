import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requireUser, getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { getViewerIdentity } from "@/lib/ads/viewer";
import { money } from "@/lib/money";
import { fromDb, splitShare, floorToCent } from "@/lib/ads/money";
import { bucketPayableAt } from "@/lib/ads/payouts";
import { dayKeyUtc } from "@/lib/ads/daykey";
import {
  PLACEMENT_BY_ENUM,
  PLACEMENTS,
  embedSnippet,
  responsiveEmbedSnippet,
  type Device,
  type PlacementDef,
  type PlacementEnum,
} from "@/lib/ads/placements";
import { PageShell, PageHeader, Card, Stat, Money, StatusBadge, BackLink } from "@/components/ui";
import { EmbedSnippets } from "../embed-snippets";
import { LocalTime } from "../local-time";
import { PayoutDestinationControls } from "./payout-destination-controls";

export const metadata = { title: "Your publisher · GnomeBeacon" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

const STATUS_NOTE: Record<string, string> = {
  PENDING: "We are reviewing your site. Your slots will start filling once it is approved.",
  ACTIVE: "Your slots are live. Ads fill them and you earn 50% of the revenue.",
  PAUSED: "This site is not serving ads right now.",
  REJECTED: "This application was not approved. See the reason below.",
};

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pending review",
  ACTIVE: "Active",
  PAUSED: "Paused",
  REJECTED: "Not approved",
};

const PAYOUT_STATUS_LABEL: Record<string, string> = {
  QUEUED: "queued",
  SENT: "sent",
  NEEDS_RECONCILE: "settling",
  FAILED: "failed",
  HELD: "held",
};

function relAgo(from: Date, now: Date): string {
  const m = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** The publisher's 50% of a day's spend, at the whole-cent floor payouts use. */
function shareOf(spend: { toString(): string } | null): string {
  return floorToCent(splitShare(fromDb(spend ?? 0)).publisher).toFixed(2);
}

function utcLabel(at: Date): string {
  return `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export default async function PublisherDashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  await requireUser();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  const now = new Date();

  const [identity, user] = [await getViewerIdentity(), await getCurrentUser()];

  const publisher = await prisma.publisher.findUnique({ where: { id } });
  const isAdmin = isSiteAdmin(user?.role);
  if (!publisher || (!isAdmin && publisher.ownerIdentityId !== identity?.id)) notFound();

  const since14 = dayKeyUtc(new Date(now.getTime() - 13 * 86_400_000));
  const since7 = dayKeyUtc(new Date(now.getTime() - 6 * 86_400_000));

  const [earnings, payoutCount, payouts, paidAgg, lifetime, byDay, byZone, zones, serveAgg] = await Promise.all([
    prisma.publisherEarning.findMany({
      where: { publisherId: id, accrued: { gt: 0 } },
      select: { dayKey: true, accrued: true },
    }),
    prisma.publisherPayout.count({ where: { publisherId: id } }),
    prisma.publisherPayout.findMany({
      where: { publisherId: id },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        campaignId: true,
        hourKey: true,
        impressions: true,
        amount: true,
        status: true,
        dcapiTxnId: true,
      },
    }),
    prisma.publisherPayout.aggregate({
      where: { publisherId: id, status: "SENT" },
      _sum: { amount: true, impressions: true },
    }),
    prisma.adStatDay.aggregate({ where: { publisherId: id }, _sum: { impressions: true, clicks: true } }),
    prisma.adStatDay.groupBy({
      by: ["day"],
      where: { publisherId: id, day: { gte: since14 } },
      _sum: { impressions: true, clicks: true, spend: true },
      orderBy: { day: "desc" },
    }),
    prisma.adStatDay.groupBy({
      by: ["zone"],
      where: { publisherId: id },
      _sum: { impressions: true, clicks: true, spend: true },
    }),
    prisma.zone.findMany({
      where: { publisherId: id },
      select: { id: true, name: true, placement: true, status: true, lastServedAt: true },
    }),
    prisma.adServeDay.groupBy({
      by: ["zone"],
      where: { publisherId: id, day: { gte: since7 } },
      _sum: { requests: true },
    }),
  ]);

  const campaignIds = [...new Set(payouts.map((p) => p.campaignId))];
  const campaignNames = new Map(
    (
      await prisma.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true, name: true } })
    ).map((c) => [c.id, c.name]),
  );

  const owner = publisher.ownerIdentityId
    ? await prisma.identity.findUnique({
        where: { id: publisher.ownerIdentityId },
        select: { mcName: true, mcUuid: true, linkStatus: true },
      })
    : null;
  const isOwner = !!identity && identity.id === publisher.ownerIdentityId;
  const staleLink = isOwner && (!owner?.mcUuid || owner.linkStatus !== "ACTIVE");

  // Headline money: exact Decimal sums over EVERY row, never a take-N window.
  const pendingTotal = earnings.reduce((s, e) => s.plus(fromDb(e.accrued)), money(0));
  const paid = fromDb(paidAgg._sum.amount ?? 0);
  const paidImpr = paidAgg._sum.impressions ?? 0;
  const totalImpr = lifetime._sum.impressions ?? 0;
  const totalClicks = lifetime._sum.clicks ?? 0;
  const totalPages = Math.max(1, Math.ceil(payoutCount / PAGE_SIZE));

  const partnerHold = publisher.payoutDelayHours > 0;
  const bucketMap = new Map<string, ReturnType<typeof money>>();
  for (const e of earnings) {
    bucketMap.set(e.dayKey, (bucketMap.get(e.dayKey) ?? money(0)).plus(fromDb(e.accrued)));
  }
  const pendingBuckets = [...bucketMap.entries()]
    .map(([dayKey, amount]) => ({ dayKey, amount, payableAt: bucketPayableAt(dayKey, publisher.payoutDelayHours) }))
    .sort((a, b) => (a.dayKey < b.dayKey ? -1 : 1));

  const zoneById = new Map(zones.map((z) => [z.id, z]));
  const requests7d = new Map(serveAgg.map((r) => [r.zone, r._sum.requests ?? 0]));
  const activeZoneRows = zones.filter((z) => z.status === "ACTIVE");

  const zoneSplit = byZone
    .map((r) => ({
      zone: r.zone,
      name: zoneById.get(r.zone)?.name ?? r.zone,
      impressions: r._sum.impressions ?? 0,
      clicks: r._sum.clicks ?? 0,
      share: shareOf(r._sum.spend),
    }))
    .sort((a, b) => money(b.share).comparedTo(money(a.share)));

  // Embeds are built from the slots this publisher ACTUALLY has, not the global
  // registry, so a site that only offers one custom placement (e.g. a Watch & Earn
  // publisher) shows only that snippet.
  const activeDefs = activeZoneRows
    .map((z) => PLACEMENT_BY_ENUM.get(z.placement as PlacementEnum))
    .filter((d): d is PlacementDef => !!d)
    .sort((a, b) => {
      const order = new Map(PLACEMENTS.map((p, i) => [p.enum, i] as const));
      return (order.get(a.enum) ?? 0) - (order.get(b.enum) ?? 0);
    });

  // A responsive header/footer snippet needs BOTH the desktop and mobile banner of
  // that position; only offer it where both are active.
  const devicesByPosition = new Map<"header" | "footer", Set<Device>>();
  for (const d of activeDefs) {
    if (!d.position) continue;
    const set = devicesByPosition.get(d.position) ?? new Set<Device>();
    set.add(d.device);
    devicesByPosition.set(d.position, set);
  }

  const h = await headers();
  const origin = `https://${h.get("host") ?? "gnomepay.org"}`;
  const responsiveItems = (["header", "footer"] as const)
    .filter((pos) => devicesByPosition.get(pos)?.has("desktop") && devicesByPosition.get(pos)?.has("mobile"))
    .map((pos) => ({
      label: `${pos === "header" ? "Header" : "Footer"} banner`,
      size: "responsive",
      code: responsiveEmbedSnippet(origin, publisher.slug, pos),
    }));
  const rawItems = activeDefs.map((p) => ({
    label: p.name,
    size: `${p.width}x${p.height}`,
    code: embedSnippet(origin, publisher.slug, p),
  }));

  const statusNote =
    publisher.status === "PAUSED" && !publisher.reviewNote
      ? "Serving is paused. An operator will follow up."
      : STATUS_NOTE[publisher.status] ?? STATUS_NOTE.PENDING;

  return (
    <PageShell width="reading">
      <BackLink href="/publishers">Publishers</BackLink>
      <PageHeader
        title={publisher.name}
        subtitle={
          <>
            <span className="font-mono">{publisher.slug}</span>
            {publisher.baseUrl && <> · {publisher.baseUrl}</>}
          </>
        }
        action={<StatusBadge status={publisher.status} label={STATUS_LABEL[publisher.status]} />}
      />

      <Card>
        <p className="text-sm text-[color:var(--gf-muted)]">{statusNote}</p>
        {(publisher.status === "PAUSED" || publisher.status === "REJECTED") && publisher.reviewNote && (
          <p className="mt-2 text-sm text-[color:var(--gf-danger)]">Review note: {publisher.reviewNote}</p>
        )}
      </Card>

      <section className="grid grid-cols-3 gap-4">
        <Stat label="Impressions" value={totalImpr.toLocaleString()} sub={`${totalClicks.toLocaleString()} clicks`} />
        <Stat
          label="Pending"
          value={<Money amount={floorToCent(pendingTotal).toFixed(2)} />}
          sub={partnerHold ? `held until each day ends + ${publisher.payoutDelayHours}h` : "paid hourly"}
          tone="primary"
        />
        <Stat label="Paid to date" value={<Money amount={paid.toFixed(2)} />} sub={`${paidImpr.toLocaleString()} views`} />
      </section>
      <p className="-mt-3 text-[11px] text-[color:var(--gf-muted)]">
        {partnerHold
          ? `You keep 50% of what your slots make. Each UTC day's earnings unlock ${publisher.payoutDelayHours} hours after the day ends, then pay to your in-game account on the next hourly run.`
          : "You keep 50% of what your slots make, paid to your in-game account on the hourly run once you have earned at least one whole cent."}
      </p>

      {partnerHold && pendingBuckets.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Pending by day</h2>
          <ul className="gf-card flex flex-col divide-y divide-[color:var(--gf-border)] p-0">
            {pendingBuckets.map((b) => (
              <li key={b.dayKey} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-sm">
                <span className="text-[color:var(--gf-muted)]">{b.dayKey}</span>
                <span className="flex items-center gap-3">
                  <span className="font-medium">
                    <Money amount={floorToCent(b.amount).toFixed(2)} />
                  </span>
                  <span className="text-xs text-[color:var(--gf-muted)]">
                    {b.payableAt.getTime() <= now.getTime() ? (
                      "pays on the next hourly run"
                    ) : (
                      <>
                        payable after <LocalTime iso={b.payableAt.toISOString()} fallback={utcLabel(b.payableAt)} />
                      </>
                    )}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Embed your ad slots</h2>
        {rawItems.length === 0 ? (
          <p className="text-xs text-[color:var(--gf-muted)]">No ad slots are enabled for this site yet.</p>
        ) : responsiveItems.length > 0 ? (
          <>
            <p className="text-xs text-[color:var(--gf-muted)]">
              Paste a snippet where you want a banner. Each one shows the desktop 728x90 on wide screens and the mobile
              300x250 on narrow ones. The ad only serves on{" "}
              <span className="font-mono">{publisher.baseUrl ?? "your registered site"}</span>.
            </p>
            <EmbedSnippets items={responsiveItems} />
            <details className="mt-1 text-xs text-[color:var(--gf-muted)]">
              <summary className="cursor-pointer hover:text-[color:var(--gf-text)]">Individual size tags (advanced)</summary>
              <div className="mt-2">
                <EmbedSnippets items={rawItems} />
              </div>
            </details>
          </>
        ) : (
          <>
            <p className="text-xs text-[color:var(--gf-muted)]">
              Paste this where you want the ad. It only serves on{" "}
              <span className="font-mono">{publisher.baseUrl ?? "your registered site"}</span>.
            </p>
            <EmbedSnippets items={rawItems} />
          </>
        )}
        {activeZoneRows.length > 0 && (
          <div className="mt-1 flex flex-col gap-1.5">
            <h3 className="text-xs font-semibold">Slot health</h3>
            {activeZoneRows.map((z) => {
              const req = requests7d.get(z.id) ?? 0;
              return (
                <div key={z.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>{z.name}</span>
                  <span className="flex items-center gap-2">
                    {req > 0 && (
                      <span className="text-[color:var(--gf-muted)]">{req.toLocaleString()} requests in 7d</span>
                    )}
                    {z.lastServedAt ? (
                      <span className="gf-badge gf-badge-primary">last served {relAgo(z.lastServedAt, now)}</span>
                    ) : publisher.status === "ACTIVE" ? (
                      <span className="gf-badge gf-badge-danger">never served, check your embed</span>
                    ) : (
                      <span className="gf-badge">no data yet</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">Payout destination</h2>
        <Card>
          {publisher.payoutAccountId > 0 ? (
            <p className="text-sm">
              Paying to {publisher.payoutKind === "FIRM" ? "firm" : "your account"}{" "}
              <span className="font-medium">{publisher.payoutRef}</span>
              <span className="text-[color:var(--gf-muted)]"> (account {publisher.payoutAccountId})</span>.
            </p>
          ) : (
            <p className="text-sm text-[color:var(--gf-muted)]">
              Your payout account is being verified. Earnings keep accruing until it is set.
            </p>
          )}
          {staleLink && (
            <p className="mt-2 text-sm text-[color:var(--gf-warn)]">
              Your Minecraft link is not active right now, so payouts may not reach you. Re-link your account, then set the
              destination again.
            </p>
          )}
        </Card>
        {isOwner && (
          <PayoutDestinationControls
            publisherId={publisher.id}
            mcName={owner?.mcName ?? null}
            pendingFirm={publisher.pendingPayoutFirm}
          />
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Earnings breakdown</h2>
        {byDay.length === 0 && zoneSplit.length === 0 ? (
          <p className="text-sm text-[color:var(--gf-muted)]">No activity yet.</p>
        ) : (
          <>
            {byDay.length > 0 && (
              <div className="gf-card overflow-x-auto p-0">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-[color:var(--gf-muted)]">
                      <th className="px-4 py-2 font-medium">Day (UTC)</th>
                      <th className="px-4 py-2 text-right font-medium">Views</th>
                      <th className="px-4 py-2 text-right font-medium">Clicks</th>
                      <th className="px-4 py-2 text-right font-medium">Your share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[color:var(--gf-border)]">
                    {byDay.map((r) => (
                      <tr key={r.day}>
                        <td className="px-4 py-2 text-[color:var(--gf-muted)]">{r.day}</td>
                        <td className="px-4 py-2 text-right">{(r._sum.impressions ?? 0).toLocaleString()}</td>
                        <td className="px-4 py-2 text-right">{(r._sum.clicks ?? 0).toLocaleString()}</td>
                        <td className="px-4 py-2 text-right">
                          <Money amount={shareOf(r._sum.spend)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {zoneSplit.length > 0 && (
              <div className="gf-card overflow-x-auto p-0">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-[color:var(--gf-muted)]">
                      <th className="px-4 py-2 font-medium">Slot (lifetime)</th>
                      <th className="px-4 py-2 text-right font-medium">Views</th>
                      <th className="px-4 py-2 text-right font-medium">Clicks</th>
                      <th className="px-4 py-2 text-right font-medium">Your share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[color:var(--gf-border)]">
                    {zoneSplit.map((r) => (
                      <tr key={r.zone}>
                        <td className="px-4 py-2 text-[color:var(--gf-muted)]">{r.name}</td>
                        <td className="px-4 py-2 text-right">{r.impressions.toLocaleString()}</td>
                        <td className="px-4 py-2 text-right">{r.clicks.toLocaleString()}</td>
                        <td className="px-4 py-2 text-right">
                          <Money amount={r.share} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Payout history</h2>
        {payoutCount === 0 ? (
          <p className="text-sm text-[color:var(--gf-muted)]">No payouts yet. They run hourly once you have earned at least a cent.</p>
        ) : (
          <>
            <ul className="gf-card flex flex-col divide-y divide-[color:var(--gf-border)] p-0">
              {payouts.map((p) => (
                <li key={p.id} className="flex flex-col gap-1 px-4 py-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate font-medium">
                      {campaignNames.get(p.campaignId) ?? p.campaignId.slice(0, 8)}
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      <span className="text-xs text-[color:var(--gf-muted)]">{p.impressions.toLocaleString()} views</span>
                      <span className="font-medium">
                        <Money amount={fromDb(p.amount).toFixed(2)} />
                      </span>
                      <StatusBadge status={p.status} label={PAYOUT_STATUS_LABEL[p.status]} />
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[color:var(--gf-muted)]">
                    <span>{p.hourKey.replace("T", " ")}:00 UTC</span>
                    <LocalTime iso={`${p.hourKey}:00:00.000Z`} />
                    {p.dcapiTxnId !== null && <span className="font-mono">txn {String(p.dcapiTxnId)}</span>}
                  </div>
                </li>
              ))}
            </ul>
            {totalPages > 1 && (
              <div className="flex items-center justify-between text-xs text-[color:var(--gf-muted)]">
                <span>
                  Page {page} of {totalPages}
                </span>
                <span className="flex gap-2">
                  {page > 1 && (
                    <Link href={`/publishers/${id}?page=${page - 1}`} className="gf-btn gf-btn-ghost gf-btn-sm">
                      Newer
                    </Link>
                  )}
                  {page < totalPages && (
                    <Link href={`/publishers/${id}?page=${page + 1}`} className="gf-btn gf-btn-ghost gf-btn-sm">
                      Older
                    </Link>
                  )}
                </span>
              </div>
            )}
          </>
        )}
      </section>
    </PageShell>
  );
}
