import Link from "next/link";
import type { Metadata } from "next";
import { browsePosts, type PostBrowsePaid, type PostBrowseSort } from "@/lib/posts";
import { getCurrentUser } from "@/lib/auth";
import { PUBLICATION_CATEGORIES } from "@/lib/validation";
import { PostCard } from "@/components/post-card";
import { ListPager } from "@/components/list-pager";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { PageShell } from "@/components/page-shell";
import { Chip } from "@/components/chip";
import { EmptyState } from "@/components/empty-state";

export const metadata: Metadata = {
  title: "Browse posts",
  description: "Every post published on Gnomestack: newest, trending, and most read, filterable by category, tag, and topic.",
  alternates: { canonical: "/posts" },
};

const PAGE_SIZE = 24;

const SORTS: { value: PostBrowseSort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "trending", label: "Trending (30 days)" },
  { value: "most-read", label: "Most read" },
];

interface PostsSearchParams {
  sort?: string;
  category?: string;
  tag?: string;
  q?: string;
  paid?: string;
  page?: string;
}

/** The post library: the cross-publication browse surface for articles. */
export default async function BrowsePostsPage({ searchParams }: { searchParams: Promise<PostsSearchParams> }) {
  const sp = await searchParams;
  const sort: PostBrowseSort = sp.sort === "trending" || sp.sort === "most-read" ? sp.sort : "newest";
  const category = sp.category && (PUBLICATION_CATEGORIES as readonly string[]).includes(sp.category) ? sp.category : undefined;
  const tag = sp.tag?.trim() || undefined;
  const q = sp.q?.trim() || undefined;
  const paid: PostBrowsePaid | undefined = sp.paid === "free" || sp.paid === "paid" ? sp.paid : undefined;
  const page = Math.max(1, Number(sp.page ?? "1") || 1);
  const user = await getCurrentUser();

  const { items, hasMore } = await browsePosts({
    sort,
    category,
    tag,
    q,
    paid,
    page,
    take: PAGE_SIZE,
    hideAiSlop: user?.hideAiSlop ?? false,
  });

  const params = { sort, category, tag, q, paid };
  const heading = q ? `Posts matching "${q}"` : tag ? `Posts tagged "${tag}"` : category ? `${category} posts` : "Browse posts";

  return (
    <PageShell width="wide" className="space-y-6">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="gf-display text-3xl sm:text-4xl">{heading}</h1>
          <p className="text-[var(--gf-muted)] mt-1">
            Every post on Gnomestack.{" "}
            <Link href="/?sort=most-subscribers" className="gf-link">
              Browse publications instead →
            </Link>
          </p>
        </div>
        <form action="/posts" method="get" className="flex items-center gap-2">
          {category && <input type="hidden" name="category" value={category} />}
          {tag && <input type="hidden" name="tag" value={tag} />}
          {paid && <input type="hidden" name="paid" value={paid} />}
          <input
            name="q"
            defaultValue={q}
            placeholder="Search posts"
            aria-label="Search posts"
            className="gf-input flex-1 min-w-[12rem] max-w-xs"
            autoComplete="off"
          />
          <span className="text-sm text-[var(--gf-muted)]">Sort</span>
          <AutoSubmitSelect name="sort" defaultValue={sort} options={SORTS} className="gf-input max-w-[12rem]" aria-label="Sort posts" />
        </form>
      </div>

      <div className="flex flex-wrap gap-2">
        <Chip active={!category} href={href({ ...params, category: undefined, page: 1 })} label="All categories" />
        {PUBLICATION_CATEGORIES.map((c) => (
          <Chip key={c} active={category === c} href={href({ ...params, category: c, page: 1 })} label={c} />
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Chip active={!paid} href={href({ ...params, paid: undefined, page: 1 })} label="All posts" />
        <Chip active={paid === "free"} href={href({ ...params, paid: "free", page: 1 })} label="Free to read" />
        <Chip active={paid === "paid"} href={href({ ...params, paid: "paid", page: 1 })} label="Paid" />
        {tag && (
          <span className="gf-badge gf-badge-primary">
            tag: {tag}{" "}
            <Link href={href({ ...params, tag: undefined, page: 1 })} className="ml-1 hover:underline" aria-label={`Clear the ${tag} tag filter`}>
              ✕
            </Link>
          </span>
        )}
      </div>

      {items.length === 0 ? (
        <EmptyState>
          {page > 1 ? (
            <>
              No posts this far back.{" "}
              <Link href={href({ ...params, page: 1 })} className="gf-link">
                Back to the first page →
              </Link>
            </>
          ) : (
            <>
              No posts match that filter.{" "}
              <Link href="/posts" className="gf-link">
                Clear filters
              </Link>
            </>
          )}
        </EmptyState>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((p) => (
            <PostCard key={p.postId} post={p} />
          ))}
        </div>
      )}

      <ListPager page={page} hasMore={hasMore} hrefFor={(n) => href({ ...params, page: n })} newerLabel="← Back" olderLabel="More posts →" />
    </PageShell>
  );
}

/** /posts href carrying every active filter; page 1 and defaults drop their params. */
function href(p: { sort?: string; category?: string; tag?: string; q?: string; paid?: string; page?: number }): string {
  const qs = new URLSearchParams();
  if (p.sort && p.sort !== "newest") qs.set("sort", p.sort);
  if (p.category) qs.set("category", p.category);
  if (p.tag) qs.set("tag", p.tag);
  if (p.q) qs.set("q", p.q);
  if (p.paid) qs.set("paid", p.paid);
  if (p.page && p.page > 1) qs.set("page", String(p.page));
  const s = qs.toString();
  return s ? `/posts?${s}` : "/posts";
}
