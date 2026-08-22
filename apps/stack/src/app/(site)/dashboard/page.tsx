import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getMyPublications, getPendingInvitations, getMyAuthorMemberships } from "@/lib/publications";
import { getMyPosts } from "@/lib/posts";
import { getMyStats } from "@/lib/stats";
import { money, formatMoney, toMoneyString } from "@/lib/money";
import { InviteResponse } from "@/components/forms/invite-response";
import { PayoutForm } from "@/components/forms/payout-form";
import { LocalDate } from "@/components/local-date";
import { isPaymentsPaused } from "@/lib/site-settings";
import { PostStatusBadge, VisibilityBadge, PubStatusBadge } from "@/components/status-badge";
import { Stat } from "@/components/stat";
import { EmptyState } from "@/components/empty-state";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { Emoji } from "@/components/emoji";

export const metadata = { title: "Studio" };

export default async function StudioPage() {
  const user = await requireUser();
  const [publications, posts, stats, invitations, memberships, link, paymentsPaused] = await Promise.all([
    getMyPublications(user.id),
    getMyPosts(user.id),
    getMyStats(user.id),
    getPendingInvitations(user.id),
    getMyAuthorMemberships(user.id),
    prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { playerName: true } }),
    isPaymentsPaused(),
  ]);

  const hasPubs = publications.length > 0;
  const escrowTotal = publications.reduce((a, p) => a.plus(money(p.escrow)), money("0"));
  const mrrTotal = publications.reduce((a, p) => a.plus(money(p.monthlyRevenue)), money("0"));
  const drafts = posts.filter((p) => p.status === "DRAFT");

  return (
    <PageShell width="office" className="space-y-8">
      <PageHeader
        title="Studio"
        subtitle="Write, publish, and manage your publications."
        action={
          <>
            <Link href="/write" className="gf-btn gf-btn-primary">
              <Emoji e="✍" /> New post
            </Link>
            <Link href="/start" className="gf-btn">
              New publication
            </Link>
          </>
        }
      />

      {invitations.length > 0 && (
        <section className="space-y-2">
          <h2 className="gf-serif text-xl font-bold">Invitations</h2>
          {invitations.map((inv) => (
            <InviteResponse key={inv.memberId} invitation={inv} />
          ))}
        </section>
      )}

      {memberships.length > 0 && (
        <section className="space-y-2">
          <h2 className="gf-serif text-xl font-bold">Writing collaborations</h2>
          <p className="text-sm text-[var(--gf-muted)]">Publications you write for, and your share of their earnings to withdraw.</p>
          <div className="space-y-2">
            {memberships.map((m) => (
              <div key={m.publicationId} className="gf-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <Link href={`/p/${m.publicationSlug}`} className="font-bold hover:underline">
                    {m.publicationTitle}
                  </Link>
                  {m.removed ? (
                    <span className="gf-badge text-xs">former member</span>
                  ) : (
                    <Link href={`/dashboard/${m.publicationSlug}/write`} className="gf-link text-sm">
                      <Emoji e="✍" /> Write a post
                    </Link>
                  )}
                </div>
                <div>
                  <div className="gf-label">{m.removed ? "Your remaining earnings" : "Your author earnings"}</div>
                  <PayoutForm publicationId={m.publicationId} escrow={m.escrow} payoutName={link?.playerName ?? null} disabled={paymentsPaused} />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {!hasPubs ? (
        <EmptyState className="space-y-4">
          <div className="text-4xl" aria-hidden>
            <Emoji e="📰" />
          </div>
          <div>
            <h2 className="gf-serif text-xl font-bold text-[var(--gf-text)]">Start your first publication</h2>
            <p className="text-[var(--gf-muted)] mt-1 max-w-md mx-auto">
              A publication is your newsletter on Gnomestack. Create one, then write and publish posts to it.
            </p>
          </div>
          <Link href="/start" className="gf-btn gf-btn-primary">
            Create a publication
          </Link>
        </EmptyState>
      ) : (
        <>
          {/* Posts: the main workspace, front and center */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="gf-serif text-2xl font-bold">
                Posts you can edit{" "}
                {drafts.length > 0 && (
                  <span className="gf-badge gf-badge-gold align-middle text-xs">{drafts.length} draft{drafts.length === 1 ? "" : "s"}</span>
                )}
                {posts.length >= 40 && <span className="text-sm font-normal text-[var(--gf-faint)]">· latest 40</span>}
              </h2>
            </div>
            {posts.length === 0 ? (
              <EmptyState>
                You haven&apos;t written any posts yet.{" "}
                <Link href="/write" className="gf-link">
                  Write your first one →
                </Link>
              </EmptyState>
            ) : (
              <ul className="gf-card divide-y divide-[var(--gf-border)]">
                {posts.map((p) => (
                  <li key={p.id} className="p-3 sm:p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <PostStatusBadge status={p.status} className="text-xs" />
                        <VisibilityBadge visibility={p.visibility} className="text-xs" />
                      </div>
                      <Link
                        href={`/dashboard/${p.pubSlug}/${p.id}/edit`}
                        className="font-bold leading-snug line-clamp-1 hover:underline mt-0.5 block"
                      >
                        {p.title}
                      </Link>
                      <div className="text-xs text-[var(--gf-faint)] truncate">
                        {p.publicationTitle}
                        {p.status === "PUBLISHED" && p.publishedAt ? (
                          <>
                            {" · "}
                            <LocalDate iso={p.publishedAt} /> · <Emoji e="👁" label="Views" /> {p.viewCount} · <Emoji e="♥" label="Likes" /> {p.likeCount} · <Emoji e="💬" label="Comments" /> {p.commentCount}
                          </>
                        ) : (
                          <>
                            {" · edited "}
                            <LocalDate iso={p.updatedAt} />
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 text-sm">
                      <Link href={`/dashboard/${p.pubSlug}/${p.id}/edit`} className="gf-link">
                        {p.status === "DRAFT" ? "Continue" : "Edit"}
                      </Link>
                      {(p.status === "PUBLISHED" || p.status === "PENDING_REVIEW" || p.status === "SCHEDULED") && (
                        <Link href={`/p/${p.pubSlug}/${p.slug}`} className="gf-link">
                          {p.status === "PUBLISHED" ? "View" : "Preview"}
                        </Link>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Earnings snapshot */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat variant="card" label="Publications" value={String(stats.publicationsCreated)} />
            <Stat variant="card" label="Subscribers" value={String(stats.totalSubscribers)} />
            <Stat variant="card" label="Est. monthly" value={`$${formatMoney(toMoneyString(mrrTotal))}`} />
            <Stat variant="card" label="To withdraw" value={`$${formatMoney(toMoneyString(escrowTotal))}`} accent />
          </div>

          {/* Publications: secondary management */}
          <section className="space-y-3">
            <h2 className="gf-serif text-2xl font-bold">Your publications</h2>
            <div className="space-y-2">
              {publications.map((p) => (
                <div key={p.id} className="gf-card p-4 flex items-center justify-between gap-3 flex-wrap">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link href={`/p/${p.slug}`} className="font-bold hover:underline truncate">
                        {p.title}
                      </Link>
                      <PubStatusBadge status={p.status} className="text-xs" />
                      {!p.hasPaidOptions && p.postCount > 0 && (
                        <Link
                          href={`/dashboard/${p.slug}#monetization`}
                          className="gf-badge gf-badge-gold text-xs"
                          title="No subscriptions, passes, or per-post pricing are on"
                        >
                          monetization off
                        </Link>
                      )}
                    </div>
                    <div className="text-xs text-[var(--gf-muted)]">
                      {p.subscriberCount} subscribers · {p.followerCount} followers · {p.postCount} posts{p.draftCount > 0 ? ` · ${p.draftCount} draft${p.draftCount === 1 ? "" : "s"}` : ""}
                    </div>
                    <div className="text-xs text-[var(--gf-faint)] tabular-nums">
                      ${formatMoney(p.monthlyRevenue)}/mo est · ${formatMoney(p.escrow)} available
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 text-sm">
                    <Link href={`/dashboard/${p.slug}/write`} className="gf-link">
                      Write
                    </Link>
                    {Number(p.escrow) > 0 && (
                      <Link href={`/dashboard/${p.slug}#earnings`} className="gf-link">
                        Withdraw
                      </Link>
                    )}
                    <Link href={`/dashboard/${p.slug}`} className="gf-btn gf-btn-ghost text-sm">
                      Manage →
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      <div className="text-sm text-[var(--gf-faint)] border-t border-[var(--gf-border)] pt-4">
        Reading on Gnomestack?{" "}
        <Link href="/inbox" className="gf-link">
          Your inbox
        </Link>{" "}
        ·{" "}
        <Link href="/library" className="gf-link">
          your library
        </Link>
      </div>
    </PageShell>
  );
}
