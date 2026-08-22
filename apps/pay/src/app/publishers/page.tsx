import Link from "next/link";
import { prisma } from "@/lib/db";
import { getViewerIdentity } from "@/lib/ads/viewer";
import { money } from "@/lib/money";
import { fromDb, floorToCent } from "@/lib/ads/money";
import { PageShell, PageHeader, Card, Money, StatusBadge } from "@/components/ui";

export const metadata = { title: "Run ads on your site · GnomeBeacon" };
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pending review",
  ACTIVE: "Active",
  PAUSED: "Paused",
  REJECTED: "Not approved",
};

export default async function PublishersPage() {
  const identity = await getViewerIdentity();
  const mine = identity
    ? await prisma.publisher.findMany({
        where: { ownerIdentityId: identity.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, slug: true, status: true },
      })
    : [];

  const ids = mine.map((p) => p.id);
  const [paidRows, pendingRows] =
    ids.length > 0
      ? await Promise.all([
          prisma.publisherPayout.groupBy({
            by: ["publisherId"],
            where: { publisherId: { in: ids }, status: "SENT" },
            _sum: { amount: true },
          }),
          prisma.publisherEarning.groupBy({
            by: ["publisherId"],
            where: { publisherId: { in: ids } },
            _sum: { accrued: true },
          }),
        ])
      : [[], []];
  const paidBy = new Map(paidRows.map((r) => [r.publisherId, fromDb(r._sum.amount ?? 0)]));
  const pendingBy = new Map(pendingRows.map((r) => [r.publisherId, fromDb(r._sum.accrued ?? 0)]));

  return (
    <PageShell width="reading">
      <PageHeader
        title="Run ads on your site, keep half the revenue"
        action={
          <Link href="/publishers/new" className="gf-btn gf-btn-primary">
            Apply to become a publisher
          </Link>
        }
      />

      {mine.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Your sites</h2>
          <ul className="flex flex-col gap-2">
            {mine.map((p) => {
              const paid = paidBy.get(p.id) ?? money(0);
              const pending = pendingBy.get(p.id) ?? money(0);
              const showEarnings = p.status === "ACTIVE" || p.status === "PAUSED" || paid.gt(0) || pending.gt(0);
              return (
                <li key={p.id}>
                  <Link
                    href={`/publishers/${p.id}`}
                    className="gf-card flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:border-[color:var(--gf-primary)]"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium">
                        {p.name} <span className="ml-1 font-mono text-xs text-[color:var(--gf-muted)]">{p.slug}</span>
                      </span>
                      {showEarnings && (
                        <span className="text-xs text-[color:var(--gf-muted)]">
                          paid <Money amount={paid.toFixed(2)} /> · pending <Money amount={floorToCent(pending).toFixed(2)} />
                        </span>
                      )}
                    </span>
                    <StatusBadge status={p.status} label={STATUS_LABEL[p.status]} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <Step n="1" title="Apply">
          Tell us about your site and where payouts should go. We review every application.
        </Step>
        <Step n="2" title="Embed">
          Once approved, paste a small iframe where you want a banner. Desktop is 728x90, mobile is 300x250.
        </Step>
        <Step n="3" title="Earn">
          Ads fill your slots. You keep 50%, paid hourly to your in-game account.
        </Step>
      </div>

      <Card>
        <h2 className="text-sm font-semibold">How it works and what we ask</h2>
        <ul className="ml-4 mt-2 list-disc space-y-1.5 text-sm text-[color:var(--gf-muted)]">
          <li>Two banner sizes, four placements: desktop 728x90 and mobile 300x250, in a header and a footer slot.</li>
          <li>Revenue split is a flat 50/50, the same for every site. You see impressions, pending, and paid on your dashboard.</li>
          <li>
            Payouts run hourly to your linked account, or a firm you nominate and we verify, once you have earned at least
            one whole cent. Partner sites' earnings unlock a day at a time, after a short hold once the day ends.
          </li>
          <li>We review every site before it can serve, and we review every ad before it runs. No gambling or banking ads, and the ad only shows on the site you registered.</li>
          <li>You need a linked Minecraft account so payouts reach you. If you have not linked one yet, applying walks you through it.</li>
        </ul>
      </Card>
    </PageShell>
  );
}

function Step({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <div className="gf-card p-4">
      <div className="mb-1 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[color:var(--gf-primary)] text-[11px] font-bold text-[color:var(--gf-bg)]">
          {n}
        </span>
        <span className="text-sm font-semibold">{title}</span>
      </div>
      <p className="text-xs text-[color:var(--gf-muted)]">{children}</p>
    </div>
  );
}
