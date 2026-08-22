import Link from "next/link";
import type { ReactNode } from "react";
import { formatMoney } from "@/lib/money";
import { unpublishPostAction, deletePostAction } from "@/lib/actions/posts";
import { setPinnedPostAction } from "@/lib/actions/publications";
import { ReviewControls } from "@/components/forms/review-controls";
import { SubmitButton } from "@/components/submit-button";
import { LocalDate } from "@/components/local-date";
import { VisibilityBadge } from "@/components/status-badge";
import { Emoji } from "@/components/emoji";
import type { DashboardPost } from "@/lib/posts";

/** Status-grouped post rows for the creator office Posts tab. */

export function PostGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="gf-label mb-2">{title}</div>
      <div className="gf-card divide-y divide-[var(--gf-border)]">{children}</div>
    </div>
  );
}

export function DashPostRow({
  post,
  pubSlug,
  publicationId,
  review = false,
  earned,
  reads,
  noRoute = false,
  pinned = false,
}: {
  post: DashboardPost;
  pubSlug: string;
  publicationId: string;
  review?: boolean;
  earned?: { net: string; count: number };
  reads?: number;
  /** Paid + live, but readers have no way to buy it (no qualifying tier, pass, or unlock price). */
  noRoute?: boolean;
  /** This post is the publication's pinned post. */
  pinned?: boolean;
}) {
  const isPublished = post.status === "PUBLISHED";
  const isPending = post.status === "PENDING_REVIEW";
  const isScheduled = post.status === "SCHEDULED";
  const linkable = isPublished || isPending || isScheduled; // owner can preview pending/scheduled
  return (
    <div className="p-3 flex items-center justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          {pinned && (
            <span aria-label="Pinned" title="Pinned to the top of your public page">
              <Emoji e="📌" />
            </span>
          )}
          {linkable ? (
            <Link href={`/p/${pubSlug}/${post.slug}`} className="font-semibold hover:underline truncate">
              {post.title}
            </Link>
          ) : (
            <span className="font-semibold truncate">{post.title}</span>
          )}
          <VisibilityBadge visibility={post.visibility} />
          {isPending && <span className="gf-badge gf-badge-gold">in review</span>}
          {noRoute && (
            <span
              className="gf-badge gf-badge-danger"
              title="This paid post can't be bought: no qualifying tier, pass, or unlock price is on offer. Turn on a monetization option or make it free."
            >
              not buyable
            </span>
          )}
        </div>
        <div className="text-xs text-[var(--gf-faint)]">
          {isPublished && post.publishedAt ? (
            <>
              Published <LocalDate iso={post.publishedAt} />
            </>
          ) : isScheduled && post.scheduledFor ? (
            <>
              Scheduled for <LocalDate iso={post.scheduledFor} format="datetime" />
            </>
          ) : isPending ? (
            "Submitted for review"
          ) : (
            "Draft"
          )}
          {isPublished ? ` · ${post.viewCount} views · ${reads ?? 0} readers · ${post.likeCount} likes · ${post.commentCount} comments` : ""}
        </div>
        {earned && Number(earned.net) > 0 && (
          <div className="text-xs font-semibold text-[var(--gf-primary-dark)] tabular-nums">
            ${formatMoney(earned.net)} earned · {earned.count} unlock{earned.count === 1 ? "" : "s"}
            {post.visibility !== "FREE" && reads != null && reads > 0 && (
              <span className="font-normal text-[var(--gf-faint)]"> · {Math.round((earned.count / reads) * 100)}% of readers</span>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        {isPublished && (
          <Link href={`/dashboard/${pubSlug}/${post.id}`} className="gf-link text-sm">
            Stats
          </Link>
        )}
        <Link href={`/dashboard/${pubSlug}/${post.id}/edit`} className="gf-link text-sm">
          Edit
        </Link>
        {review ? (
          <ReviewControls postId={post.id} />
        ) : (
          <>
            {isPublished && (
              <form action={setPinnedPostAction}>
                <input type="hidden" name="publicationId" value={publicationId} />
                <input type="hidden" name="postId" value={pinned ? "" : post.id} />
                <SubmitButton variant="plain" className="text-xs! px-2! py-1!">
                  {pinned ? "Unpin" : "Pin"}
                </SubmitButton>
              </form>
            )}
            {isPublished && (
              <form action={unpublishPostAction}>
                <input type="hidden" name="postId" value={post.id} />
                <SubmitButton
                  variant="plain"
                  className="text-xs! px-2! py-1!"
                  confirm={`Unpublish "${post.title}"? Readers can't open it until you publish again.`}
                >
                  Unpublish
                </SubmitButton>
              </form>
            )}
            <form action={deletePostAction}>
              <input type="hidden" name="postId" value={post.id} />
              <SubmitButton
                variant="danger"
                className="text-xs! px-2! py-1!"
                confirm={
                  earned && earned.count > 0
                    ? `"${post.title}" has ${earned.count} paid unlock${earned.count === 1 ? "" : "s"}, so it can't be deleted. Unpublish it instead?`
                    : `Permanently delete "${post.title}"? This can't be undone.`
                }
              >
                Delete
              </SubmitButton>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
