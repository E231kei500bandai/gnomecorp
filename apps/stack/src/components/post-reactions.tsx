"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { Emoji } from "@/components/emoji";
import { AwardPicker } from "@/components/award-picker";
import { setPostReactionAction, type Reaction } from "@/lib/actions/posts";
import type { AwardSummary } from "@/lib/awards/read";

/**
 * The post's engagement control: like, dislike (count creator/admin-only), give an
 * award, and jump to comments, all in one bar. Rendered twice from one instance, a
 * prominent bar at the foot of the article AND a sticky floating bar that follows
 * the reader, both driven by the same state so they never disagree. The given
 * awards show as a borderless strip under the foot bar, each with the sender's name.
 *
 * Like/dislike are optimistic (no router.refresh). Sending an award opens the picker
 * and refreshes the post so the strip and counts update.
 */
export function PostReactions({
  postId,
  initialLikeCount,
  initialDislikeCount,
  initialReaction,
  commentCount,
  authed,
  showDislikeCount,
  awardSummary,
  awardable,
  signinHref,
}: {
  postId: string;
  initialLikeCount: number;
  initialDislikeCount: number;
  initialReaction: Reaction;
  commentCount: number;
  authed: boolean;
  /** The viewer is the post's creator (or an admin): show the raw dislike number. */
  showDislikeCount: boolean;
  /** Live awards on the post (null when the post is not awardable to display). */
  awardSummary: AwardSummary | null;
  /** Awards are on, the publication is active, and this is not the viewer's own post. */
  awardable: boolean;
  /** Where to send a signed-out reader who taps an engagement control. */
  signinHref: string;
}) {
  const router = useRouter();

  // Display state. `reactionRef` mirrors `reaction` synchronously so rapid clicks
  // compute their counter deltas off the true latest intent, not a stale render.
  const [reaction, setReaction] = useState<Reaction>(initialReaction);
  const reactionRef = useRef<Reaction>(initialReaction);
  const [likeCount, setLikeCount] = useState(initialLikeCount);
  const [dislikeCount, setDislikeCount] = useState(initialDislikeCount);

  // Replay the pop animation per activation by remounting the icon (key bump).
  const [likePulse, setLikePulse] = useState(0);
  const [dislikePulse, setDislikePulse] = useState(0);

  const [pickerOpen, setPickerOpen] = useState(false);

  // Out-of-order guard: only the most recent request reconciles the counts.
  const seq = useRef(0);

  function toggle(kind: "like" | "dislike") {
    if (!authed) {
      router.push(signinHref);
      return;
    }
    const prev = reactionRef.current;
    const target: Reaction = prev === kind ? "none" : kind;
    reactionRef.current = target;
    setReaction(target);
    setLikeCount((c) => c + ((target === "like" ? 1 : 0) - (prev === "like" ? 1 : 0)));
    setDislikeCount((c) => c + ((target === "dislike" ? 1 : 0) - (prev === "dislike" ? 1 : 0)));
    if (target === kind) (kind === "like" ? setLikePulse : setDislikePulse)((n) => n + 1);

    const mySeq = ++seq.current;
    const fd = new FormData();
    fd.set("postId", postId);
    fd.set("reaction", target);
    void setPostReactionAction(fd).then((res) => {
      if (mySeq !== seq.current) return; // a newer click supersedes this reconcile
      reactionRef.current = res.reaction;
      setReaction(res.reaction);
      setLikeCount(res.likeCount);
      setDislikeCount(res.dislikeCount);
    });
  }

  function award() {
    if (!authed) {
      router.push(signinHref);
      return;
    }
    setPickerOpen(true);
  }

  // Show the floating bar only while the foot bar sits below the viewport (i.e. the
  // reader hasn't reached it yet). Once it's on screen, or scrolled past, hide it.
  const anchorRef = useRef<HTMLDivElement>(null);
  const [showFloating, setShowFloating] = useState(false);
  useEffect(() => {
    const el = anchorRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => setShowFloating(!entry.isIntersecting && entry.boundingClientRect.top > 0),
      { threshold: 0 },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const shared = {
    reaction,
    likeCount,
    dislikeCount,
    commentCount,
    showDislikeCount,
    likePulse,
    dislikePulse,
    onToggle: toggle,
    awardable,
    awardCount: awardSummary?.total ?? 0,
    onAward: award,
  };

  return (
    <>
      <div>
        <div ref={anchorRef}>
          <ReactionBar {...shared} variant="foot" />
        </div>
        {awardSummary && awardSummary.total > 0 && (
          <div className="mt-3">
            <AwardsStrip summary={awardSummary} />
          </div>
        )}
      </div>

      {/* Sticky floating bar: same state, mirrored. Hidden from the a11y tree while
          off-screen so screen readers don't meet the controls twice. */}
      <div
        aria-hidden={!showFloating}
        className={clsx(
          "fixed inset-x-0 bottom-4 z-40 flex justify-center px-4 transition-all duration-200 ease-out motion-reduce:transition-none",
          showFloating ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0",
        )}
      >
        <ReactionBar {...shared} variant="floating" inert={!showFloating} />
      </div>

      {pickerOpen && <AwardPicker postId={postId} onClose={() => setPickerOpen(false)} onSent={() => router.refresh()} />}
    </>
  );
}

function ReactionBar({
  reaction,
  likeCount,
  dislikeCount,
  commentCount,
  showDislikeCount,
  likePulse,
  dislikePulse,
  onToggle,
  awardable,
  awardCount,
  onAward,
  variant,
  inert = false,
}: {
  reaction: Reaction;
  likeCount: number;
  dislikeCount: number;
  commentCount: number;
  showDislikeCount: boolean;
  likePulse: number;
  dislikePulse: number;
  onToggle: (kind: "like" | "dislike") => void;
  awardable: boolean;
  awardCount: number;
  onAward: () => void;
  variant: "foot" | "floating";
  inert?: boolean;
}) {
  const floating = variant === "floating";
  const tab = inert ? -1 : 0;
  const iconSize = floating ? "h-[18px] w-[18px]" : "h-6 w-6";
  return (
    <div
      className={clsx(
        "flex items-center",
        floating
          ? "gap-1 rounded-full border border-[var(--gf-border-2)] bg-[var(--gf-surface)]/95 p-1 shadow-[var(--gf-shadow)] backdrop-blur"
          : "gap-2 flex-wrap border-y border-[var(--gf-border)] py-4",
      )}
    >
      <ReactButton
        kind="like"
        active={reaction === "like"}
        count={likeCount}
        showCount
        pulse={likePulse}
        floating={floating}
        tabIndex={tab}
        onClick={() => onToggle("like")}
      />
      <ReactButton
        kind="dislike"
        active={reaction === "dislike"}
        count={dislikeCount}
        showCount={showDislikeCount}
        pulse={dislikePulse}
        floating={floating}
        tabIndex={tab}
        onClick={() => onToggle("dislike")}
      />

      {awardable && (
        <button
          type="button"
          onClick={onAward}
          tabIndex={tab}
          aria-label={awardCount > 0 ? `Give an award (${awardCount.toLocaleString()} given)` : "Give an award"}
          title="Give an award"
          className={clsx(
            "inline-flex items-center gap-1.5 rounded-full font-semibold text-[var(--gf-accent-dark)] transition-colors hover:text-[var(--gf-accent-ink)]",
            floating ? "px-3 py-1.5 text-sm" : "px-4 py-2 text-base",
          )}
        >
          <GiftIcon className={iconSize} />
          {awardCount > 0 && <span className="tabular-nums">{awardCount.toLocaleString()}</span>}
        </button>
      )}

      <div className={clsx("h-6 w-px bg-[var(--gf-border)]", floating ? "mx-0.5" : "mx-1")} aria-hidden />

      <a
        href="#comments"
        tabIndex={tab}
        aria-label={`${commentCount.toLocaleString()} comment${commentCount === 1 ? "" : "s"}`}
        className={clsx(
          "inline-flex items-center gap-1.5 rounded-full font-semibold text-[var(--gf-muted)] transition-colors hover:text-[var(--gf-text)]",
          floating ? "px-3 py-1.5 text-sm" : "px-3 py-2 text-sm",
        )}
      >
        <CommentIcon className={floating ? "h-[18px] w-[18px]" : "h-5 w-5"} />
        <span className="tabular-nums">{commentCount.toLocaleString()}</span>
      </a>
    </div>
  );
}

/** The borderless given-awards strip: the badges, then who sent which one. */
function AwardsStrip({ summary }: { summary: AwardSummary }) {
  const moreThanShown = summary.total - summary.recent.length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {summary.badges.map((b) => (
          <span
            key={b.key}
            title={`Given ${b.count.toLocaleString()} ${b.count === 1 ? "time" : "times"}`}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--gf-surface-2)] px-2 py-0.5 text-sm"
          >
            <Emoji e={b.emoji} className="text-base" />
            <span className="tabular-nums text-[var(--gf-muted)]">{b.count.toLocaleString()}</span>
          </span>
        ))}
      </div>
      {summary.recent.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--gf-faint)]">
          {summary.recent.map((r, i) => (
            <span key={i} className="inline-flex items-center gap-1" title={r.message ?? undefined}>
              <Emoji e={r.emoji} className="text-sm" />
              <span>{r.senderName ?? "a reader"}</span>
            </span>
          ))}
          {moreThanShown > 0 && <span>and {moreThanShown.toLocaleString()} more</span>}
        </div>
      )}
    </div>
  );
}

function ReactButton({
  kind,
  active,
  count,
  showCount,
  pulse,
  floating,
  tabIndex,
  onClick,
}: {
  kind: "like" | "dislike";
  active: boolean;
  count: number;
  showCount: boolean;
  pulse: number;
  floating: boolean;
  tabIndex: number;
  onClick: () => void;
}) {
  const like = kind === "like";
  const label = active
    ? like
      ? `Remove your like (${count.toLocaleString()} likes)`
      : "Remove your dislike"
    : like
      ? `Like this post (${count.toLocaleString()} likes)`
      : "Dislike this post";
  // The like turns ember; the dislike a muted slate (deliberately quieter than the like).
  const activeColor = like ? "text-[var(--gf-primary)]" : "text-[var(--gf-muted)]";
  return (
    <button
      type="button"
      onClick={onClick}
      tabIndex={tabIndex}
      aria-pressed={active}
      aria-label={label}
      title={label}
      className={clsx(
        "group inline-flex items-center gap-1.5 rounded-full font-semibold transition-colors",
        floating ? "px-3 py-1.5 text-sm" : "px-4 py-2 text-base",
        active ? activeColor : "text-[var(--gf-faint)] hover:text-[var(--gf-text)]",
        active && !floating && (like ? "bg-[var(--gf-primary-soft)]" : "bg-[var(--gf-surface-2)]"),
      )}
    >
      <span
        key={pulse}
        className={clsx("inline-flex", pulse > 0 && "gf-react-pop")}
        // The key bump remounts this span each activation so the pop replays.
      >
        {like ? (
          <HeartIcon filled={active} className={floating ? "h-[18px] w-[18px]" : "h-6 w-6"} />
        ) : (
          <ThumbDownIcon filled={active} className={floating ? "h-[18px] w-[18px]" : "h-6 w-6"} />
        )}
      </span>
      {showCount && <span className="tabular-nums">{count.toLocaleString()}</span>}
    </button>
  );
}

/* --- Icons: one path each, filled when active / outlined when not. --- */

function HeartIcon({ filled, className }: { filled: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.8}
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
    </svg>
  );
}

function ThumbDownIcon({ filled, className }: { filled: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.8}
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.73v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z" />
    </svg>
  );
}

function GiftIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M20 6h-2.18c.11-.31.18-.65.18-1 0-1.66-1.34-3-3-3-1.05 0-1.96.54-2.5 1.35l-.5.67-.5-.68C10.96 2.54 10.05 2 9 2 7.34 2 6 3.34 6 5c0 .35.07.69.18 1H4c-1.11 0-1.99.89-1.99 2L2 19c0 1.11.89 2 2 2h16c1.11 0 2-.89 2-2V8c0-1.11-.89-2-2-2zm-5-2c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zM9 4c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm11 15H4v-2h16v2zm0-5H4V8h5.08L7 10.83 8.62 12 11 8.76l1-1.36 1 1.36L15.38 12 17 10.83 14.92 8H20v6z" />
    </svg>
  );
}

function CommentIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  );
}
