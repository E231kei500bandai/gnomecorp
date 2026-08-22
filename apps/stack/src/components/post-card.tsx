import Link from "next/link";
import { AiSlopBadge } from "@/components/ai-slop-badge";
import { LocalDate } from "@/components/local-date";
import { PostStats } from "@/components/post-stats";
import { CoverImage } from "@/components/cover-image";
import { Emoji } from "@/components/emoji";
import { sizedUpload } from "@/lib/cover";
import type { FeedItem } from "@/lib/posts";

/** A published post in a discovery grid: cover, access badge, publication, title, author. */
export function PostCard({ post }: { post: FeedItem }) {
  const paid = post.visibility !== "FREE";
  // Fall back to the publication's cover so a post without its own image still
  // shows branded artwork instead of an empty placeholder.
  const cover = post.coverImageUrl ?? post.publicationCoverImageUrl;
  return (
    <Link
      href={`/p/${post.pubSlug}/${post.postSlug}`}
      className="gf-card overflow-hidden flex flex-col group transition-shadow hover:shadow-lg"
    >
      <div className="aspect-[16/9] bg-[var(--gf-surface-2)] overflow-hidden relative">
        {cover ? (
          <CoverImage
            src={cover}
            width={640}
            className="w-full h-full object-cover transition-transform group-hover:scale-105"
            fallbackClassName="w-full h-full flex items-center justify-center text-4xl opacity-30"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-4xl opacity-30"><Emoji e="🍄" /></div>
        )}
        <span className={`gf-lock absolute top-2 left-2 ${paid ? "" : "gf-lock-free"}`}>{paid ? <><Emoji e="🔒" /> Paid</> : "Free"}</span>
        {post.aiFlagged && <AiSlopBadge className="absolute top-2 right-2" />}
      </div>
      <div className="p-4 flex flex-col gap-1 flex-1">
        <div className="flex items-center gap-1.5 text-xs text-[var(--gf-faint)] min-w-0">
          {post.publicationLogoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={sizedUpload(post.publicationLogoUrl, 320)} alt="" loading="lazy" decoding="async" className="w-4 h-4 rounded object-cover shrink-0" />
          ) : (
            <span aria-hidden><Emoji e="🍄" /></span>
          )}
          <span className="truncate">{post.publicationTitle}</span>
        </div>
        <h3 className="gf-serif font-bold leading-snug line-clamp-2">{post.title}</h3>
        {post.subtitle && <p className="text-sm text-[var(--gf-muted)] line-clamp-2 flex-1">{post.subtitle}</p>}
        <p className="text-xs text-[var(--gf-faint)] mt-1 truncate">
          by {post.authorName}
          {post.publishedAt && (
            <>
              {" · "}
              <LocalDate iso={post.publishedAt} />
            </>
          )}
        </p>
        <PostStats views={post.viewCount} likes={post.likeCount} comments={post.commentCount} awards={post.awardCount} className="mt-1.5" />
      </div>
    </Link>
  );
}
