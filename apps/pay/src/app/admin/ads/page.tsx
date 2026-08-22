import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { fromDb } from "@/lib/ads/money";
import { getAccountFunding } from "@/lib/ads/accounts";
import { Section, Money, Num, AdminEmpty } from "@/components/admin/ui";
import { ReviewControls } from "./review-controls";

export const metadata = { title: "Ad review · GnomeBeacon" };
export const dynamic = "force-dynamic";

export default async function AdminAdsPage() {
  await requireArea("ads");
  const pending = await prisma.campaign.findMany({
    where: { status: "PENDING_REVIEW" },
    orderBy: { createdAt: "asc" },
    include: {
      // Select creative fields explicitly so we never load the (large) asset bytes
      // into the page render; the image is fetched lazily from the asset route.
      creatives: {
        select: { id: true, assetMime: true, width: true, height: true },
        orderBy: { width: "desc" },
      },
      publisher: { select: { name: true } },
      account: { select: { id: true, identityId: true } },
    },
  });

  const accountIds = [...new Set(pending.map((c) => c.accountId))];

  // Advertiser context per distinct account, in parallel: funding (so the reviewer can
  // see the budget is actually locked), identity, and campaign history.
  const [fundingEntries, identities, historyRows] = await Promise.all([
    Promise.all(
      accountIds.map(async (accountId) => {
        const f = await getAccountFunding(accountId);
        return [
          accountId,
          {
            balance: f.balance.toFixed(2),
            locked: f.locked.toFixed(2),
            available: f.available.toFixed(2),
            covered: !f.available.lt(0),
          },
        ] as const;
      }),
    ),
    prisma.identity.findMany({
      where: { id: { in: [...new Set(pending.map((c) => c.account.identityId))] } },
      select: { id: true, mcName: true, discordId: true },
    }),
    accountIds.length
      ? prisma.campaign.groupBy({
          by: ["accountId", "status"],
          where: { accountId: { in: accountIds } },
          _count: true,
        })
      : [],
  ]);
  const funding = new Map(fundingEntries);
  const identityBy = new Map(identities.map((i) => [i.id, i]));
  const history = new Map<string, { total: number; rejected: number }>();
  for (const r of historyRows) {
    const h = history.get(r.accountId) ?? { total: 0, rejected: 0 };
    h.total += r._count;
    if (r.status === "REJECTED") h.rejected += r._count;
    history.set(r.accountId, h);
  }

  return (
    <div className="flex flex-col gap-5">
      <Section title="Ad review" right={<span className="adm-faint text-xs adm-num">{pending.length}</span>} bare>
        {pending.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>Nothing awaiting review.</AdminEmpty>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {pending.map((c) => {
              const f = funding.get(c.accountId);
              const identity = identityBy.get(c.account.identityId);
              const h = history.get(c.accountId);
              const prior = Math.max(0, (h?.total ?? 1) - 1);
              return (
                <div key={c.id} className="adm-card flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium text-[color:var(--adm-text)]" title={c.id}>
                      {c.name}
                    </span>
                    <span className="text-xs adm-num adm-dim">
                      <Money amount={fromDb(c.maxBid).toFixed(2)} />/ad · <Money amount={fromDb(c.totalBudget).toFixed(2)} /> total
                    </span>
                  </div>
                  <div className="text-xs adm-dim">
                    {c.publisher.name} · {c.zones.length ? c.zones.join(", ") : "all placements"}
                    {c.daypartStart !== null && ` · ${c.daypartStart}:00 to ${c.daypartEnd}:00 viewer-local`}
                  </div>
                  <div className="text-xs adm-dim">
                    <Link href={`/admin/ads/accounts/${c.accountId}`} className="adm-link">
                      {identity?.mcName ?? "unlinked"}
                    </Link>
                    {identity?.discordId && <span className="adm-faint"> · discord {identity.discordId}</span>}
                    {" · balance "}
                    <Money amount={f?.balance ?? "?"} />
                    {" · "}
                    <Num value={prior} /> prior campaign{prior === 1 ? "" : "s"}
                    {(h?.rejected ?? 0) > 0 && <span className="adm-warn">, {h!.rejected} rejected</span>}
                  </div>
                  <div className="text-xs">
                    <span className="adm-dim">Clicks go to </span>
                    <a href={c.landingUrl} target="_blank" rel="noreferrer" className="adm-link">
                      {c.landingUrl}
                    </a>
                  </div>
                  {f &&
                    (f.covered ? (
                      <div className="text-xs adm-pos">
                        Funded: <Money amount={f.locked} /> locked, <Money amount={f.balance} /> advertiser balance.
                      </div>
                    ) : (
                      <div className="text-xs adm-neg">
                        Under-funded: advertiser balance <Money amount={f.balance} /> does not cover{" "}
                        <Money amount={f.locked} /> of committed budget. Approving will hold this campaign.
                      </div>
                    ))}
                  {c.reviewNote && <div className="text-xs adm-warn">{c.reviewNote}</div>}
                  <div className="flex flex-wrap gap-3">
                    {c.creatives.map((cr) => (
                      <a
                        key={cr.id}
                        href={`/api/ads/asset/${cr.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex flex-col gap-1"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/ads/asset/${cr.id}`}
                          alt={`${cr.width}x${cr.height} banner`}
                          className="rounded border border-[color:var(--adm-border)] bg-[color:var(--adm-bg)] object-contain"
                          style={{
                            width: Math.min(cr.width, 364),
                            height: (Math.min(cr.width, 364) / cr.width) * cr.height,
                          }}
                        />
                        <span className="text-[10px] adm-faint">
                          {cr.width}x{cr.height}
                        </span>
                      </a>
                    ))}
                    {c.creatives.length === 0 && <span className="text-xs adm-neg">No banners uploaded.</span>}
                  </div>
                  <ReviewControls campaignId={c.id} />
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}
