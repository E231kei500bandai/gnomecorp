import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getFeedPage } from "@/lib/posts";
import { getUnlockedPostIds } from "@/lib/access";
import { getReadPostIds } from "@/lib/reader";
import { PostStats } from "@/components/post-stats";
import { LocalDate } from "@/components/local-date";
import { ListPager } from "@/components/list-pager";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { sizedUpload } from "@/lib/cover";
import { Emoji } from "@/components/emoji";
import { clsx } from "clsx";
import type { FeedItem } from "@/lib/posts";

export const metadata = { title: "Inbox" };

const PAGE_SIZE = 30;
// A prolific publication shouldn't bury everyone else: consecutive runs from
// the same publication collapse past this many rows.
const RUN_CAP = 2;

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const user = await requireUser();
  const page = Math.max(1, Number((await searchParams).page ?? "1") || 1);
  const { items: feed, hasMore } = await getFeedPage(user.id, page, PAGE_SIZE, user.hideAiSlop);
  // Lock badges respect everything that grants access: per-post unlocks PLUS the
  // viewer's subscriptions and unexpired passes (a paying subscriber's own inbox
  // used to mark their publication's posts "Paid").
  const [unlocked, subs, passes, readIds] = await Promise.all([
    getUnlockedPostIds(
      user.id,
      feed.map((f) => f.postId),
    ),
    prisma.subscription.findMany({
      where: { subscriberId: user.id, status: { in: ["ACTIVE", "PAST_DUE"] } },
      select: { publicationId: true },
    }),
    prisma.pass.findMany({ where: { holderId: user.id, expiresAt: { gt: new Date() } }, select: { publicationId: true } }),
    getReadPostIds(
      user.id,
      feed.map((f) => f.postId),
    ),
  ]);
  const grantingPubs = new Set([...subs, ...passes].map((x) => x.publicationId));
  const days = groupFeed(feed);

  return (
    <PageShell width="reading" className="space-y-6">
      <PageHeader title="Your inbox" subtitle="The latest from publications you follow and subscribe to." />

      {feed.length === 0 ? (
        <EmptyState className="space-y-2">
          {page > 1 ? (
            <p>
              Nothing this far back.{" "}
              <Link href="/inbox" className="gf-link">
                Back to the latest →
              </Link>
            </p>
          ) : (
            <>
              <p>Your inbox is empty.</p>
              <p>
                <Link href="/?sort=most-subscribers" className="gf-link">
                  Browse publications →
                </Link>{" "}
                and follow a few to fill it up.
              </p>
            </>
          )}
        </EmptyState>
      ) : (
        <div className="space-y-5">
          {days.map((day) => (
            <section key={day.key}>
              {/* Headers label the UTC day the rows are GROUPED by; a viewer-local
                  label would duplicate/contradict headers near midnight UTC. */}
              <h2 className="gf-label mb-2">{formatUtcDay(day.key)}</h2>
              <ul className="gf-card divide-y divide-[var(--gf-border)]">
                {day.entries.map((e) =>
                  e.kind === "post" ? (
                    <FeedRow
                      key={e.item.postId}
                      item={e.item}
                      unlocked={unlocked.has(e.item.postId) || grantingPubs.has(e.item.publicationId)}
                      read={readIds.has(e.item.postId)}
                    />
                  ) : (
                    <li key={`more-${e.pubSlug}-${e.afterPostId}`}>
                      <Link
                        href={`/p/${e.pubSlug}`}
                        className="block px-4 py-2.5 text-sm text-[var(--gf-muted)] hover:bg-[var(--gf-surface-2)] transition-colors"
                      >
                        +{e.count} more from {e.pubTitle} →
                      </Link>
                    </li>
                  ),
                )}
              </ul>
            </section>
          ))}
        </div>
      )}

      <ListPager page={page} hasMore={hasMore} hrefFor={(n) => (n > 1 ? `/inbox?page=${n}` : "/inbox")} olderLabel="Older posts →" newerLabel="← Newer posts" />
    </PageShell>
  );
}

/** Deterministic UTC day label matching groupFeed's UTC bucketing. */
function formatUtcDay(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

type FeedEntry =
  | { kind: "post"; item: FeedItem }
  | { kind: "more"; pubSlug: string; pubTitle: string; count: number; afterPostId: string };

interface FeedDay {
  key: string;
  firstIso: string;
  entries: FeedEntry[];
}

/** Group the page's posts by publish day, collapsing consecutive same-publication
 *  runs beyond RUN_CAP into a "+N more from X" row. */
function groupFeed(items: FeedItem[]): FeedDay[] {
  const days: { key: string; firstIso: string; items: FeedItem[] }[] = [];
  for (const item of items) {
    const key = item.publishedAt.slice(0, 10);
    const last = days[days.length - 1];
    if (!last || last.key !== key) days.push({ key, firstIso: item.publishedAt, items: [item] });
    else last.items.push(item);
  }
  return days.map((d) => {
    const entries: FeedEntry[] = [];
    let i = 0;
    while (i < d.items.length) {
      let j = i;
      while (j < d.items.length && d.items[j].publicationId === d.items[i].publicationId) j++;
      const run = d.items.slice(i, j);
      for (const item of run.slice(0, RUN_CAP)) entries.push({ kind: "post", item });
      if (run.length > RUN_CAP) {
        entries.push({
          kind: "more",
          pubSlug: run[0].pubSlug,
          pubTitle: run[0].publicationTitle,
          count: run.length - RUN_CAP,
          afterPostId: run[RUN_CAP - 1].postId,
        });
      }
      i = j;
    }
    return { key: d.key, firstIso: d.firstIso, entries };
  });
}

function FeedRow({ item, unlocked, read }: { item: FeedItem; unlocked: boolean; read: boolean }) {
  const paid = item.visibility !== "FREE";
  // Use the publication's cover when the post has none, so the row still shows art.
  const cover = item.coverImageUrl ?? item.publicationCoverImageUrl;
  return (
    <li>
      <Link
        href={`/p/${item.pubSlug}/${item.postSlug}`}
        className={clsx("flex gap-4 p-4 hover:bg-[var(--gf-surface-2)] transition-colors", read && "opacity-65")}
      >
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={sizedUpload(cover, 320)}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-24 h-16 rounded-lg object-cover border border-[var(--gf-border)] shrink-0 hidden sm:block"
          />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 text-xs text-[var(--gf-faint)] mb-1">
            {item.publicationLogoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={sizedUpload(item.publicationLogoUrl, 320)} alt="" loading="lazy" decoding="async" className="w-4 h-4 rounded object-cover" />
            ) : (
              <span aria-hidden><Emoji e="🍄" /></span>
            )}
            <span className="font-medium text-[var(--gf-muted)] truncate">{item.publicationTitle}</span>
            {item.publishedAt && (
              <span>
                · <LocalDate iso={item.publishedAt} />
              </span>
            )}
            {read && <span className="gf-badge text-[10px]!">read</span>}
          </div>
          <div className="flex items-center gap-2 mb-0.5">
            {paid ? (
              unlocked ? (
                <span className="gf-lock gf-lock-free">Unlocked</span>
              ) : (
                <span className="gf-lock"><Emoji e="🔒" /> Paid</span>
              )
            ) : (
              <span className="gf-lock gf-lock-free">Free</span>
            )}
          </div>
          <h3 className="gf-serif font-bold leading-snug line-clamp-2">{item.title}</h3>
          {item.subtitle && <p className="text-sm text-[var(--gf-muted)] line-clamp-1 mt-0.5">{item.subtitle}</p>}
          <p className="text-xs text-[var(--gf-faint)] mt-1">by {item.authorName}</p>
          <PostStats views={item.viewCount} likes={item.likeCount} comments={item.commentCount} awards={item.awardCount} className="mt-1" />
        </div>
      </Link>
    </li>
  );
}
