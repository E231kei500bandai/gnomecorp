import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getPublicationForEdit } from "@/lib/publications";
import { getPostStatsDetail } from "@/lib/creator-stats";
import { getPostAnalytics } from "@/lib/analytics";
import { formatMoney } from "@/lib/money";
import { rotatePreviewTokenAction, clearPreviewTokenAction } from "@/lib/actions/posts";
import { SubmitButton } from "@/components/submit-button";
import { LocalDate } from "@/components/local-date";
import { Stat } from "@/components/stat";
import { EmptyState } from "@/components/empty-state";

export const metadata: Metadata = { title: "Post stats" };

/** Per-post deep stats: readers over time, who bought the unlock, conversion.
 *  The data sat in PostView/PostUnlock all along; this page makes it visible. */
export default async function PostStatsPage({ params }: { params: Promise<{ pub: string; postId: string }> }) {
  const { pub, postId } = await params;
  const user = await requireUser();
  const edit = await getPublicationForEdit(pub, user.id);
  if (!edit) notFound();

  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      visibility: true,
      publishedAt: true,
      viewCount: true,
      likeCount: true,
      dislikeCount: true,
      commentCount: true,
      awardCount: true,
      awardNetTotal: true,
      publicationId: true,
      previewToken: true,
      unlockPrice: true,
    },
  });
  if (!post || post.publicationId !== edit.id) notFound();

  const paid = post.visibility !== "FREE";
  const [stats, analytics] = await Promise.all([getPostStatsDetail(post.id, paid), getPostAnalytics(post.id)]);
  const maxDaily = Math.max(1, ...stats.daily.map((d) => d.reads));
  const maxViews = Math.max(1, ...analytics.series.views);
  const published = post.status === "PUBLISHED";

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <div className="space-y-2">
        <Link href={`/dashboard/${edit.slug}/posts`} className="gf-link text-sm">
          ← All posts
        </Link>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold leading-snug">{post.title}</h1>
            <p className="text-sm text-[var(--gf-faint)] mt-0.5">
              {published && post.publishedAt ? (
                <>
                  Published <LocalDate iso={post.publishedAt.toISOString()} />
                </>
              ) : (
                post.status.replace("_", " ").toLowerCase()
              )}
              {paid ? " · paid" : " · free"}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0 text-sm">
            {published && (
              <Link href={`/p/${edit.slug}/${post.slug}`} className="gf-link">
                View
              </Link>
            )}
            {published && paid && (
              <Link href={`/p/${edit.slug}/${post.slug}?preview=reader`} className="gf-link" title="See exactly what a reader without access gets: the teaser and the paywall">
                View as reader
              </Link>
            )}
            <Link href={`/dashboard/${edit.slug}/${post.id}/edit`} className="gf-btn gf-btn-ghost text-sm">
              Edit
            </Link>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        <Stat variant="card" label="Views" value={post.viewCount.toLocaleString()} />
        <Stat variant="card" label="Readers (signed in)" value={stats.uniqueReads.toLocaleString()} />
        <Stat variant="card" label="Likes" value={post.likeCount.toLocaleString()} />
        <Stat variant="card" label="Dislikes" value={post.dislikeCount.toLocaleString()} />
        <Stat variant="card" label="Comments" value={post.commentCount.toLocaleString()} />
        <Stat variant="card" label="Awards" value={post.awardCount.toLocaleString()} />
        <Stat variant="card" label="From awards" value={`$${formatMoney(post.awardNetTotal.toString())}`} />
      </div>

      {published && (
        <section className="gf-card p-5 space-y-4">
          <div className="gf-label">Last 30 days</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <Stat variant="inset" label="Views (7d)" value={analytics.window.views7d.toLocaleString()} accent />
            <Stat variant="inset" label="Views (30d)" value={analytics.window.views30d.toLocaleString()} />
            <Stat variant="inset" label="Likes (30d)" value={analytics.window.likes30d.toLocaleString()} />
            <Stat variant="inset" label="Comments (30d)" value={analytics.window.comments30d.toLocaleString()} />
            <Stat variant="inset" label="Awards (30d)" value={analytics.window.awards30d.toLocaleString()} />
          </div>
          <div>
            <div className="gf-label mb-2">Views per day</div>
            <div className="flex items-end gap-px h-24">
              {analytics.series.views.map((v, i) => (
                <div key={analytics.series.axis[i]} className="flex-1 flex flex-col justify-end" title={`${analytics.series.axis[i]}: ${v.toLocaleString()} views`}>
                  <div
                    className="w-full rounded-t bg-[var(--gf-primary)]"
                    style={{ height: `${Math.round((v / maxViews) * 100)}%`, minHeight: v > 0 ? "3px" : "0" }}
                  />
                </div>
              ))}
            </div>
            <div className="flex justify-between text-[10px] text-[var(--gf-faint)] mt-1">
              <span>30 days ago</span>
              <span>today</span>
            </div>
          </div>
        </section>
      )}

      {published && (
        <section className="gf-card p-5 space-y-2">
          <div className="gf-label">Signed-in readers per day, last 30 days</div>
          <div className="flex items-end gap-px h-24">
            {stats.daily.map((d) => (
              <div key={d.day} className="flex-1 flex flex-col justify-end" title={`${d.day}: ${d.reads}`}>
                <div
                  className="w-full rounded-t bg-[var(--gf-primary)]"
                  style={{ height: `${Math.round((d.reads / maxDaily) * 100)}%`, minHeight: d.reads > 0 ? "3px" : "0" }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-[var(--gf-faint)]">
            <span>30 days ago</span>
            <span>today</span>
          </div>
        </section>
      )}

      {paid && (
        <section className="space-y-3">
          <h2 className="font-bold text-lg">
            Unlocks{stats.unlockCount > 0 ? ` (${stats.unlockCount} · $${formatMoney(stats.unlockNet)} net)` : ""}
            {stats.conversionPct != null && stats.unlockCount > 0 && (
              <span className="text-sm font-normal text-[var(--gf-faint)]"> · {stats.conversionPct}% of signed-in readers</span>
            )}
          </h2>
          {stats.unlockBuyers.length === 0 ? (
            <EmptyState className="text-sm">
              {post.unlockPrice == null ? "This post has no per-post unlock price." : "No unlocks yet."}
            </EmptyState>
          ) : (
            <div className="gf-card divide-y divide-[var(--gf-border)] max-h-80 overflow-auto">
              {stats.unlockBuyers.map((u, i) => (
                <div key={i} className="p-3 flex items-center justify-between gap-3 text-sm">
                  <span className="font-medium truncate">{u.buyer}</span>
                  <span className="flex items-center gap-3 text-xs text-[var(--gf-faint)] shrink-0">
                    <span className="font-semibold text-sm text-[var(--gf-primary-dark)] tabular-nums">${formatMoney(u.net)}</span>
                    <LocalDate iso={u.at} />
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {!published && (
        <section className="gf-card p-5 space-y-3">
          <div>
            <h2 className="font-bold text-lg">Draft preview link</h2>
            <p className="text-sm text-[var(--gf-muted)]">
              Anyone with the link can read this draft. Rotating it cuts off the old link.
            </p>
          </div>
          {post.previewToken ? (
            <div className="space-y-2">
              <code className="block gf-inset px-3 py-2 text-xs break-all select-all">
                https://gnomestack.com/p/{edit.slug}/{post.slug}?preview={post.previewToken}
              </code>
              <div className="flex gap-2">
                <form action={rotatePreviewTokenAction}>
                  <input type="hidden" name="postId" value={post.id} />
                  <SubmitButton variant="plain" className="text-xs! px-3! py-1!">
                    Rotate link
                  </SubmitButton>
                </form>
                <form action={clearPreviewTokenAction}>
                  <input type="hidden" name="postId" value={post.id} />
                  <SubmitButton variant="danger" className="text-xs! px-3! py-1!">
                    Revoke
                  </SubmitButton>
                </form>
              </div>
            </div>
          ) : (
            <form action={rotatePreviewTokenAction}>
              <input type="hidden" name="postId" value={post.id} />
              <SubmitButton variant="plain" className="text-sm!">
                Create preview link
              </SubmitButton>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
