import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getPublicationForEdit, getMyPublications } from "@/lib/publications";
import { getDashboardPosts } from "@/lib/posts";
import { getPostUnlockRevenue, getPostUniqueReads } from "@/lib/creator-stats";
import { PubDashShell } from "@/components/dashboard/pub-shell";
import { PostGroup, DashPostRow } from "@/components/dashboard/post-table";
import { EmptyState } from "@/components/empty-state";

export async function generateMetadata({ params }: { params: Promise<{ pub: string }> }): Promise<Metadata> {
  const { pub } = await params;
  return { title: `Posts · ${pub}` };
}

/** The full post table: every status, grouped, with the publication's tag
 *  vocabulary (creators previously had no way to see their own taxonomy). */
export default async function PublicationPostsPage({ params }: { params: Promise<{ pub: string }> }) {
  const { pub } = await params;
  const user = await requireUser();
  const edit = await getPublicationForEdit(pub, user.id);
  if (!edit) notFound();

  const [mine, posts, unlockRev, uniqueReads] = await Promise.all([
    getMyPublications(user.id),
    getDashboardPosts(edit.id),
    getPostUnlockRevenue(edit.id),
    getPostUniqueReads(edit.id),
  ]);
  const data = mine.find((p) => p.id === edit.id);
  if (!data) notFound();

  const pending = posts.filter((p) => p.status === "PENDING_REVIEW");
  const drafts = posts.filter((p) => p.status === "DRAFT");
  const scheduled = posts.filter((p) => p.status === "SCHEDULED");
  const published = posts.filter((p) => p.status === "PUBLISHED");

  // A live (or scheduled) paid post with no way for a reader to actually buy it.
  const passRoute = edit.passesEnabled && data.passOptions.length > 0;
  const noRoute = (p: (typeof posts)[number]) =>
    p.visibility !== "FREE" &&
    (p.status === "PUBLISHED" || p.status === "SCHEDULED") &&
    !(edit.subscriptionsEnabled && data.tiers.some((t) => (p.visibility === "TIER" ? t.level >= (p.minTierLevel ?? 0) : true))) &&
    !passRoute &&
    !(edit.perPostEnabled && p.hasUnlockPrice);

  // The publication's tag vocabulary, by use count.
  const tagCounts = new Map<string, number>();
  for (const p of posts) for (const t of p.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  const tags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);

  return (
    <PubDashShell
      slug={edit.slug}
      title={data.title}
      status={edit.status}
      subscriberCount={data.subscriberCount}
      followerCount={data.followerCount}
      publishedCount={published.length}
      active="posts"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="font-bold text-lg">All posts ({posts.length})</h2>
        <div className="flex items-center gap-3 text-sm">
          <a href={`/dashboard/${edit.slug}/export?what=posts`} className="gf-link">
            Export posts (.md)
          </a>
          <Link href={`/dashboard/${edit.slug}/write`} className="gf-link">
            + New post
          </Link>
        </div>
      </div>

      {tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="gf-label">Your tags:</span>
          {tags.map(([t, count]) => (
            <Link key={t} href={`/p/${edit.slug}?tag=${encodeURIComponent(t)}`} className="gf-badge hover:underline" title={`View posts tagged ${t}`}>
              {t} <span className="text-[var(--gf-faint)] tabular-nums">{count}</span>
            </Link>
          ))}
        </div>
      )}

      {posts.length === 0 ? (
        <EmptyState>
          No posts yet.{" "}
          <Link href={`/dashboard/${edit.slug}/write`} className="gf-link">
            Write your first →
          </Link>
        </EmptyState>
      ) : (
        <>
          {pending.length > 0 && (
            <PostGroup title={`In review (${pending.length})`}>
              {pending.map((p) => (
                <DashPostRow key={p.id} post={p} pubSlug={edit.slug} publicationId={edit.id} review />
              ))}
            </PostGroup>
          )}
          {drafts.length > 0 && (
            <PostGroup title={`Drafts (${drafts.length})`}>
              {drafts.map((p) => (
                <DashPostRow key={p.id} post={p} pubSlug={edit.slug} publicationId={edit.id} />
              ))}
            </PostGroup>
          )}
          {scheduled.length > 0 && (
            <PostGroup title={`Scheduled (${scheduled.length})`}>
              {scheduled.map((p) => (
                <DashPostRow key={p.id} post={p} pubSlug={edit.slug} publicationId={edit.id} noRoute={noRoute(p)} />
              ))}
            </PostGroup>
          )}
          {published.length > 0 && (
            <PostGroup title={`Published (${published.length})`}>
              {published.map((p) => (
                <DashPostRow
                  key={p.id}
                  post={p}
                  pubSlug={edit.slug}
                  publicationId={edit.id}
                  earned={unlockRev.get(p.id)}
                  reads={uniqueReads.get(p.id)}
                  noRoute={noRoute(p)}
                  pinned={edit.pinnedPostId === p.id}
                />
              ))}
            </PostGroup>
          )}
        </>
      )}
    </PubDashShell>
  );
}
