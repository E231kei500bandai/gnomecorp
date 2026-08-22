import Link from "next/link";
import type { FeedItem } from "@/lib/posts";
import { CoverImage } from "@/components/cover-image";
import { Emoji } from "@/components/emoji";
import { LocalDate } from "@/components/local-date";
import { PostStats } from "@/components/post-stats";
import { AiSlopBadge } from "@/components/ai-slop-badge";
import { sizedUpload } from "@/lib/cover";

/** The hero content hook: one large post (admin-featured, else top trending).
 *  With a cover it's image-left / content-right; without one it falls back to a
 *  clean text-forward card so it never shows an empty image panel. */
export function PostSpotlight({ post }: { post: FeedItem }) {
  const paid = post.visibility !== "FREE";

  const lock = <span className={`gf-lock ${paid ? "" : "gf-lock-free"}`}>{paid ? <><Emoji e="🔒" /> Paid</> : "Free"}</span>;
  const publication = (
    <div className="flex items-center gap-2 text-sm text-[var(--gf-muted)] min-w-0">
      {post.publicationLogoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={sizedUpload(post.publicationLogoUrl, 320)} alt="" decoding="async" className="w-5 h-5 rounded object-cover shrink-0" />
      ) : (
        <span aria-hidden><Emoji e="🍄" /></span>
      )}
      <span className="truncate">{post.publicationTitle}</span>
    </div>
  );
  const byline = (
    <p className="text-xs text-[var(--gf-faint)]">
      by {post.authorName}
      {post.publishedAt && (
        <>
          {" · "}
          <LocalDate iso={post.publishedAt} />
        </>
      )}
    </p>
  );

  // No cover → a confident, text-forward editorial spotlight (no empty image box).
  if (!post.coverImageUrl) {
    return (
      <Link
        href={`/p/${post.pubSlug}/${post.postSlug}`}
        className="gf-card overflow-hidden relative flex flex-col justify-center gap-4 p-8 sm:p-10 min-h-[20rem] bg-gradient-to-br from-[var(--gf-surface)] to-[var(--gf-surface-2)] group hover:shadow-lg transition-shadow"
      >
        <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-[var(--gf-primary)]" />
        <div className="flex items-center gap-2 flex-wrap">
          {lock}
          {publication}
          {post.aiFlagged && <AiSlopBadge />}
        </div>
        <h2 className="gf-display text-3xl sm:text-4xl leading-tight">{post.title}</h2>
        {post.subtitle && <p className="gf-serif text-lg text-[var(--gf-muted)] line-clamp-3">{post.subtitle}</p>}
        {byline}
        <PostStats views={post.viewCount} likes={post.likeCount} comments={post.commentCount} awards={post.awardCount} />
        <span className="gf-btn gf-btn-primary self-start mt-1">Read this post →</span>
      </Link>
    );
  }

  // With cover → image left, content right.
  return (
    <Link
      href={`/p/${post.pubSlug}/${post.postSlug}`}
      className="gf-card overflow-hidden grid md:grid-cols-2 group hover:shadow-lg transition-shadow"
    >
      <div className="aspect-[16/9] md:aspect-auto md:min-h-[19rem] bg-[var(--gf-surface-2)] overflow-hidden relative">
        <CoverImage
          src={post.coverImageUrl}
          width={1280}
          eager
          className="w-full h-full object-cover transition-transform group-hover:scale-105"
          fallbackClassName="w-full h-full flex items-center justify-center text-7xl opacity-30"
        />
        <span className={`gf-lock absolute top-3 left-3 ${paid ? "" : "gf-lock-free"}`}>{paid ? <><Emoji e="🔒" /> Paid</> : "Free"}</span>
        {post.aiFlagged && <AiSlopBadge className="absolute top-3 right-3" />}
      </div>
      <div className="p-6 sm:p-8 flex flex-col gap-3 justify-center">
        {publication}
        <h2 className="gf-display text-2xl sm:text-3xl leading-tight">{post.title}</h2>
        {post.subtitle && <p className="gf-serif text-[var(--gf-muted)] line-clamp-3">{post.subtitle}</p>}
        {byline}
        <PostStats views={post.viewCount} likes={post.likeCount} comments={post.commentCount} awards={post.awardCount} />
        <span className="gf-btn gf-btn-primary self-start mt-2">Read this post →</span>
      </div>
    </Link>
  );
}
