import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getPublicationForEdit, getMyPublications, getPublicationMembers } from "@/lib/publications";
import { getDashboardPosts } from "@/lib/posts";
import { getPublicationRevenue, getPublicationPayoutHistory, getLast30, getRecentSales } from "@/lib/creator-stats";
import { formatMoney } from "@/lib/money";
import { PayoutForm } from "@/components/forms/payout-form";
import { isPaymentsPaused } from "@/lib/site-settings";
import { ReviewControls } from "@/components/forms/review-controls";
import { LocalDate } from "@/components/local-date";
import { PubDashShell } from "@/components/dashboard/pub-shell";
import { Stat } from "@/components/stat";
import { PayoutStatusBadge } from "@/components/status-badge";
import { EmptyState } from "@/components/empty-state";

export async function generateMetadata({ params }: { params: Promise<{ pub: string }> }): Promise<Metadata> {
  const { pub } = await params;
  return { title: `Manage ${pub}` };
}

/** The office's front page: how it's going (last 30 days), the money, what
 *  needs review, and what just sold. Posts / Audience / Settings are tabs. */
export default async function PublicationOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ pub: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { pub } = await params;
  const { notice } = await searchParams;
  const user = await requireUser();

  const edit = await getPublicationForEdit(pub, user.id);
  if (!edit) notFound();

  const [mine, posts, link, members, revenue, payouts, last30, sales, paymentsPaused] = await Promise.all([
    getMyPublications(user.id),
    getDashboardPosts(edit.id),
    prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { playerName: true } }),
    getPublicationMembers(edit.id),
    getPublicationRevenue(edit.id),
    getPublicationPayoutHistory(edit.id, 5),
    getLast30(edit.id),
    getRecentSales(edit.id, 10),
    isPaymentsPaused(),
  ]);
  const data = mine.find((p) => p.id === edit.id);
  if (!data) notFound();

  const pending = posts.filter((p) => p.status === "PENDING_REVIEW");
  const published = posts.filter((p) => p.status === "PUBLISHED");
  const recent = posts.slice(0, 5);

  const noticeText =
    notice === "delete-blocked-unlocks"
      ? "That post has paid unlocks, so it can't be deleted. Unpublish it instead."
      : notice === "no-purchase-route"
        ? "Readers have no way to buy that post. Turn on a monetization option or set an unlock price, then try again."
        : null;

  return (
    <PubDashShell
      slug={edit.slug}
      title={data.title}
      status={edit.status}
      subscriberCount={data.subscriberCount}
      followerCount={data.followerCount}
      publishedCount={published.length}
      active="overview"
    >
      {noticeText && (
        <div className="gf-card border-[var(--gf-danger)] p-4 text-sm" role="status">
          {noticeText}
        </div>
      )}

      {/* Last 30 days: everything else on this page is all-time. */}
      <section className="gf-card p-5 space-y-3">
        <h2 className="font-bold text-lg">Last 30 days</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <Stat variant="inset" label="Revenue (net)" value={`$${formatMoney(last30.revenue)}`} accent />
          <Stat variant="inset" label="Views" value={last30.views.toLocaleString()} />
          <Stat variant="inset" label="Readers (signed in)" value={last30.readers.toLocaleString()} />
          <Stat variant="inset" label="New subscribers" value={String(last30.newSubs)} />
          <Stat variant="inset" label="Ended subscriptions" value={String(last30.endedSubs)} danger={last30.endedSubs > 0} />
        </div>
      </section>

      {/* Review queue: the things waiting on YOU come before the money. */}
      {pending.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-bold text-lg">Waiting for review ({pending.length})</h2>
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {pending.map((p) => (
              <div key={p.id} className="p-3 flex items-center justify-between gap-3 flex-wrap">
                <Link href={`/p/${edit.slug}/${p.slug}`} className="font-semibold hover:underline truncate">
                  {p.title}
                </Link>
                <div className="flex items-center gap-2">
                  <Link href={`/dashboard/${edit.slug}/${p.id}/edit`} className="gf-link text-sm">
                    Edit
                  </Link>
                  <ReviewControls postId={p.id} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Earnings + payout */}
      <section id="earnings" className="gf-card p-5 space-y-3 scroll-mt-20">
        <h2 className="font-bold text-lg">Earnings</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Stat variant="inset" label={members.length > 0 ? "Your share available" : "Escrow available"} value={`$${formatMoney(data.escrow)}`} accent />
          <Stat variant="inset" label="Est. monthly revenue" value={`$${formatMoney(data.monthlyRevenue)}`} />
          <Stat variant="inset" label="Active subscribers" value={String(data.subscriberCount)} />
        </div>
        <div className="border-t border-[var(--gf-border)] pt-3">
          <div className="gf-label mb-2">
            All-time revenue · ${formatMoney(revenue.total)}
            {members.length > 0 && <span className="normal-case font-normal"> (publication-wide; team shares come out of this)</span>}
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Stat variant="inset" label="Subscriptions" value={`$${formatMoney(revenue.subscriptions)}`} />
            <Stat variant="inset" label="Passes" value={`$${formatMoney(revenue.passes)}`} />
            <Stat variant="inset" label="Post unlocks" value={`$${formatMoney(revenue.unlocks)}`} />
          </div>
        </div>
        <div>
          <div className="gf-label">Pay out to your Minecraft account</div>
          <PayoutForm publicationId={edit.id} escrow={data.escrow} payoutName={link?.playerName ?? null} disabled={paymentsPaused} />
        </div>
        {payouts.length > 0 && (
          <details className="border-t border-[var(--gf-border)] pt-3">
            <summary className="text-sm gf-link cursor-pointer select-none">Payout history</summary>
            <div className="divide-y divide-[var(--gf-border)] mt-2">
              {payouts.map((p, i) => (
                <div key={i} className="py-2 flex items-center justify-between gap-3 text-sm">
                  <span className="font-semibold tabular-nums">${formatMoney(p.amount)}</span>
                  <div className="flex items-center gap-2 text-xs text-[var(--gf-faint)]">
                    <PayoutStatusBadge status={p.status} className="text-xs" />
                    {p.toName && <span>{p.toName}</span>}
                    <span>
                      <LocalDate iso={p.createdAt} />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* Recent sales: the bank statement. */}
      <section className="space-y-3">
        <h2 className="font-bold text-lg">Recent sales</h2>
        {sales.length === 0 ? (
          <EmptyState className="text-sm">No sales yet.</EmptyState>
        ) : (
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {sales.map((s, i) => (
              <div key={i} className="p-3 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <span className="font-medium">{s.buyer}</span>{" "}
                  <span className="text-[var(--gf-muted)]">
                    {s.kind === "subscription" ? "renewed/joined" : s.kind === "pass" ? "bought a pass:" : "unlocked:"} {s.detail}
                  </span>
                </div>
                <div className="flex items-center gap-3 shrink-0 text-xs text-[var(--gf-faint)]">
                  <span className="font-semibold text-sm text-[var(--gf-primary-dark)] tabular-nums">${formatMoney(s.net)}</span>
                  <LocalDate iso={s.at} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Latest posts, with the full table one tab over. */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-bold text-lg">Latest posts</h2>
          <Link href={`/dashboard/${edit.slug}/posts`} className="gf-link text-sm">
            All posts ({posts.length}) →
          </Link>
        </div>
        {recent.length === 0 ? (
          <EmptyState>
            No posts yet.{" "}
            <Link href={`/dashboard/${edit.slug}/write`} className="gf-link">
              Write your first →
            </Link>
          </EmptyState>
        ) : (
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {recent.map((p) => (
              <div key={p.id} className="p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="font-semibold truncate block">{p.title}</span>
                  <span className="text-xs text-[var(--gf-faint)]">
                    {p.status === "PUBLISHED" && p.publishedAt ? (
                      <>
                        Published <LocalDate iso={p.publishedAt} /> · {p.viewCount} views
                      </>
                    ) : (
                      p.status.replace("_", " ").toLowerCase()
                    )}
                  </span>
                </div>
                <Link href={`/dashboard/${edit.slug}/${p.id}/edit`} className="gf-link text-sm shrink-0">
                  Edit
                </Link>
              </div>
            ))}
          </div>
        )}
      </section>
    </PubDashShell>
  );
}
