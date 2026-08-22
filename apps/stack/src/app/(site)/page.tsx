import Link from "next/link";
import {
  listPublications,
  featuredPublications,
  trendingPublications,
  categoryCounts,
  type PublicationSort,
  type PublicationCard as PublicationCardData,
} from "@/lib/publications";
import { getFeed, getRecentPosts, getTrendingPosts, featuredPosts, searchPosts, browsePosts, type FeedItem } from "@/lib/posts";
import { getCurrentUser } from "@/lib/auth";
import { PUBLICATION_CATEGORIES } from "@/lib/validation";
import { PublicationCard } from "@/components/publication-card";
import { PostCard } from "@/components/post-card";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { PostSpotlight } from "@/components/home/post-spotlight";
import { Rail } from "@/components/home/rail";
import { ValueStrip } from "@/components/home/value-strip";
import { HowItWorks } from "@/components/home/how-it-works";
import { CategoryNav } from "@/components/home/category-nav";

const SORTS: PublicationSort[] = ["trending", "newest", "most-subscribers"];
const SORT_OPTIONS = [
  // The "trending" value ranks featured-then-subscribers (a static order, not a
  // momentum signal), so the label says what it is.
  { value: "trending", label: "Top" },
  { value: "newest", label: "Newest" },
  { value: "most-subscribers", label: "Most subscribers" },
];

/** Home = the discovery surface. With no filter it's a content-forward curated
 *  landing (spotlights, post + writer rails, categories, creator track); once the
 *  visitor searches / picks a category or sort it becomes a results view. */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string; sort?: string }>;
}) {
  const sp = await searchParams;
  const category = (PUBLICATION_CATEGORIES as readonly string[]).includes(sp.category ?? "") ? sp.category : undefined;
  const q = sp.q?.trim() || undefined;
  const sortParam = (SORTS as string[]).includes(sp.sort ?? "") ? (sp.sort as PublicationSort) : undefined;

  const user = await getCurrentUser();
  const hideAi = user?.hideAiSlop ?? false;

  if (!q && !category && !sortParam) return <Landing hideAi={hideAi} userId={user?.id ?? null} />;

  const sort = sortParam ?? "newest";
  // Result lists are capped; the headings must not present a capped length as a
  // total ("(12)" when 80 posts match), so caps are named and surfaced as "N+".
  const PUB_RESULTS_CAP = 60;
  const POST_RESULTS_CAP = 12;
  const [publications, matchedPosts, categoryPosts] = await Promise.all([
    listPublications({ category, q, sort, take: PUB_RESULTS_CAP, hideAiSlop: hideAi }),
    q ? searchPosts(q, POST_RESULTS_CAP, hideAi) : Promise.resolve([]),
    // Picking a category should surface its ARTICLES, not just its publications.
    category && !q ? browsePosts({ category, take: 8, hideAiSlop: hideAi }).then((r) => r.items) : Promise.resolve([]),
  ]);
  const heading = q
    ? `Publications matching "${q}"`
    : category
      ? `${category} publications`
      : "All publications";

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 space-y-8">
      <form action="/" method="get" className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="sort" value={sort} />
        {category && <input type="hidden" name="category" value={category} />}
        <input
          name="q"
          defaultValue={q}
          placeholder="Search publications and posts"
          aria-label="Search publications and posts"
          className="gf-input flex-1 min-w-[14rem] max-w-md"
          autoComplete="off"
        />
        <button type="submit" className="gf-btn gf-btn-primary">
          Search
        </button>
        <Link href="/start" className="gf-btn">
          Start a publication
        </Link>
      </form>

      <div className="flex flex-wrap gap-2">
        <CategoryChip active={!category} href={chipHref(q, sort)} label="All" />
        {PUBLICATION_CATEGORIES.map((c) => (
          <CategoryChip key={c} active={category === c} href={chipHref(q, sort, c)} label={c} />
        ))}
      </div>

      {q && matchedPosts.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <h2 className="gf-serif text-2xl font-bold">
              Posts matching &quot;{q}&quot;{" "}
              <span className="text-[var(--gf-faint)] text-lg font-semibold tabular-nums">
                ({matchedPosts.length >= POST_RESULTS_CAP ? `${POST_RESULTS_CAP}+` : matchedPosts.length})
              </span>
            </h2>
            <Link href={`/posts?q=${encodeURIComponent(q)}`} className="gf-link text-sm">
              All matching posts →
            </Link>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {matchedPosts.map((p) => (
              <PostCard key={p.postId} post={p} />
            ))}
          </div>
        </section>
      )}

      {categoryPosts.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <h2 className="gf-serif text-2xl font-bold">Posts in {category}</h2>
            <Link href={`/posts?category=${encodeURIComponent(category!)}`} className="gf-link text-sm">
              All {category} posts →
            </Link>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {categoryPosts.map((p) => (
              <PostCard key={p.postId} post={p} />
            ))}
          </div>
        </section>
      )}

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h1 className="gf-serif text-2xl font-bold">
            {heading}{" "}
            <span className="text-[var(--gf-faint)] text-lg font-semibold tabular-nums">
              ({publications.length >= PUB_RESULTS_CAP ? `${PUB_RESULTS_CAP}+` : publications.length})
            </span>
          </h1>
          <form action="/" method="get" className="flex items-center gap-2">
            {category && <input type="hidden" name="category" value={category} />}
            {q && <input type="hidden" name="q" value={q} />}
            <span className="text-sm text-[var(--gf-muted)]">Sort</span>
            <AutoSubmitSelect name="sort" defaultValue={sort} options={SORT_OPTIONS} className="gf-input max-w-[12rem]" aria-label="Sort publications" />
          </form>
        </div>

        {publications.length === 0 ? (
          <div className="gf-card p-10 text-center text-[var(--gf-muted)]">
            No publications match that filter.{" "}
            <Link href="/" className="gf-link">
              Clear filters
            </Link>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {publications.map((pub) => (
              <PublicationCard key={pub.id} pub={pub} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

async function Landing({ hideAi, userId }: { hideAi: boolean; userId: string | null }) {
  const [featured, featuredPubs, trending, trendingPubs, recent, topPubs, newPubs, counts, inboxRail] = await Promise.all([
    featuredPosts(6, hideAi),
    featuredPublications(6, hideAi),
    getTrendingPosts(8, hideAi),
    trendingPublications(6, hideAi),
    getRecentPosts(12, hideAi),
    listPublications({ sort: "most-subscribers", take: 7, hideAiSlop: hideAi, requirePosts: true }),
    listPublications({ sort: "newest", take: 7, hideAiSlop: hideAi, requirePosts: true }),
    categoryCounts(),
    // A returning reader's own content leads the page; strangers get the pitch.
    userId ? getFeed(userId, 4, hideAi) : Promise.resolve([]),
  ]);

  // Hero post: an admin pick wins, else the hottest trending post (no longer a
  // frozen all-time view leader - getTrendingPosts now decays by age).
  const spotPost: FeedItem | null = featured[0] ?? trending[0] ?? null;
  // Featured writer: an admin pick wins; otherwise fall back to who's hot right
  // now (trendingPubs), then the all-time most-subscribed. In the fallback path,
  // prefer a publication that ISN'T the hero post's, so the two spotlights don't
  // show the same publisher (the reported "defaults to the same" symptom).
  const heroPubId = spotPost?.publicationId ?? null;
  const fallbackPubs = [...trendingPubs, ...topPubs];
  const spotPub: PublicationCardData | null =
    featuredPubs[0] ?? fallbackPubs.find((p) => p.id !== heroPubId) ?? fallbackPubs[0] ?? null;

  // Posts: show each once across hero + post rails (progressive de-dup).
  const seenPost = new Set<string>();
  if (spotPost) seenPost.add(spotPost.postId);
  const pickPosts = (list: FeedItem[], n: number) => {
    const out: FeedItem[] = [];
    for (const p of list) {
      if (seenPost.has(p.postId)) continue;
      seenPost.add(p.postId);
      out.push(p);
      if (out.length >= n) break;
    }
    return out;
  };
  const picksRail = pickPosts(featured, 4);
  const trendingRail = pickPosts(trending, 4);
  const freshRail = pickPosts(recent, 8);

  // Publications: only drop the spotlight from rails (a top pub may legitimately
  // also be a featured writer).
  const exceptSpotPub = (list: PublicationCardData[]) => (spotPub ? list.filter((p) => p.id !== spotPub.id) : list);
  const featuredPubsRail = exceptSpotPub(featuredPubs).slice(0, 6);
  const topPubsRail = exceptSpotPub(topPubs).slice(0, 6);
  const newPubsRail = exceptSpotPub(newPubs).slice(0, 6);

  return (
    <div>
      {inboxRail.length > 0 && (
        <section className="bg-[var(--gf-surface)] border-b border-[var(--gf-border)]">
          <div className="max-w-6xl mx-auto px-4 py-8">
            <Rail title="In your inbox" seeAllHref="/inbox" cols={4}>
              {inboxRail.map((p) => (
                <PostCard key={p.postId} post={p} />
              ))}
            </Rail>
          </div>
        </section>
      )}
      <section className="bg-[var(--gf-surface)] border-b border-[var(--gf-border)]">
        <div className="max-w-6xl mx-auto px-4 py-8 sm:py-10 space-y-6">
          <div className={spotPost ? "grid lg:grid-cols-[2fr_1fr] gap-6 items-stretch" : ""}>
            {spotPost && <PostSpotlight post={spotPost} />}
            <div className="flex flex-col gap-4">
              {spotPub && (
                <div className="space-y-2">
                  <div className="gf-serif text-sm font-bold text-[var(--gf-muted)]">Featured writer</div>
                  <PublicationCard pub={spotPub} />
                </div>
              )}
              {userId ? (
                // Signed-in readers don't need the product pitch: a compact
                // search + browse card in its place.
                <div className="gf-card p-5 flex flex-col gap-3">
                  <form action="/" method="get" className="flex gap-2">
                    <input
                      name="q"
                      placeholder="Search publications and posts"
                      aria-label="Search publications and posts"
                      className="gf-input flex-1 min-w-0"
                      autoComplete="off"
                    />
                    <button type="submit" className="gf-btn">
                      Search
                    </button>
                  </form>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    <Link href="/posts" className="gf-link">
                      Browse posts →
                    </Link>
                    <Link href="/?sort=most-subscribers" className="gf-link">
                      Publications →
                    </Link>
                    <Link href="/leaderboard" className="gf-link">
                      Leaderboards →
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="gf-card p-5 flex flex-col gap-3">
                  <div>
                    <h1 className="gf-serif text-xl font-bold leading-snug">Read &amp; write on DemocracyCraft</h1>
                    <p className="text-sm text-[var(--gf-muted)] mt-1">
                      Follow free, subscribe to support writers, or start your own publication and keep 100%.
                    </p>
                  </div>
                  <Link href="/start" className="gf-btn gf-btn-primary w-full text-center">
                    Start a publication
                  </Link>
                  <form action="/" method="get" className="flex gap-2">
                    <input
                      name="q"
                      placeholder="Search"
                      aria-label="Search publications and posts"
                      className="gf-input flex-1 min-w-0"
                      autoComplete="off"
                    />
                    <button type="submit" className="gf-btn">
                      Search
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
          {!userId && <ValueStrip />}
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-8 space-y-12">
        {picksRail.length > 0 && (
          <Rail title="Editor picks" seeAllHref="/posts" cols={4}>
            {picksRail.map((p, i) => (
              <MobileTrim key={p.postId} hide={i >= 4}>
                <PostCard post={p} />
              </MobileTrim>
            ))}
          </Rail>
        )}
        {trendingRail.length > 0 && (
          <Rail title="Trending posts" seeAllHref="/posts?sort=trending" cols={4}>
            {trendingRail.map((p, i) => (
              <MobileTrim key={p.postId} hide={i >= 4}>
                <PostCard post={p} />
              </MobileTrim>
            ))}
          </Rail>
        )}
        {freshRail.length > 0 && (
          <Rail title="Fresh posts" seeAllHref="/posts" cols={4}>
            {freshRail.map((p, i) => (
              <MobileTrim key={p.postId} hide={i >= 4}>
                <PostCard post={p} />
              </MobileTrim>
            ))}
          </Rail>
        )}
        {featuredPubsRail.length > 0 && (
          <Rail title="Featured writers">
            {featuredPubsRail.map((pub, i) => (
              <MobileTrim key={pub.id} hide={i >= 3}>
                <PublicationCard pub={pub} />
              </MobileTrim>
            ))}
          </Rail>
        )}
        {topPubsRail.length > 0 && (
          <Rail title="Most subscribed" seeAllHref="/?sort=most-subscribers">
            {topPubsRail.map((pub, i) => (
              <MobileTrim key={pub.id} hide={i >= 3}>
                <PublicationCard pub={pub} />
              </MobileTrim>
            ))}
          </Rail>
        )}
        {newPubsRail.length > 0 && (
          <Rail title="New publications" seeAllHref="/?sort=newest">
            {newPubsRail.map((pub, i) => (
              <MobileTrim key={pub.id} hide={i >= 3}>
                <PublicationCard pub={pub} />
              </MobileTrim>
            ))}
          </Rail>
        )}
        <CategoryNav counts={counts} />
        {!userId && <HowItWorks />}
      </div>
    </div>
  );
}

/** The mobile landing was ~35 full-width cards in one scroll; later rail items
 *  hide below `sm` (the rail's "See all" carries the rest). */
function MobileTrim({ hide, children }: { hide: boolean; children: React.ReactNode }) {
  return <div className={hide ? "max-sm:hidden" : ""}>{children}</div>;
}

/** Results-view chip href: switching category keeps the active search and sort. */
function chipHref(q: string | undefined, sort: string, category?: string): string {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  p.set("sort", sort);
  if (category) p.set("category", category);
  return `/?${p.toString()}`;
}

function CategoryChip({ active, href, label }: { active: boolean; href: string; label: string }) {
  return (
    <Link href={href} className={`gf-badge ${active ? "gf-badge-primary" : ""}`}>
      {label}
    </Link>
  );
}
