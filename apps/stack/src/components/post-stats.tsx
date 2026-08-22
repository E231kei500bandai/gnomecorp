import { Emoji } from "@/components/emoji";

/** Compact engagement row for a post: views, likes, comments. Views are optional
 *  (some surfaces don't fetch them). Mirrors the inline style used across the app. */
export function PostStats({
  views,
  likes,
  comments,
  awards,
  className = "",
}: {
  views?: number;
  likes: number;
  comments: number;
  /** Award count. Optional, and only shown when above zero so cards stay uncluttered. */
  awards?: number;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-3 text-xs text-[var(--gf-faint)] tabular-nums ${className}`}>
      {views != null && (
        <span title={`${views.toLocaleString()} view${views === 1 ? "" : "s"}`}><Emoji e="👁" label="Views" /> {views.toLocaleString()}</span>
      )}
      <span title={`${likes.toLocaleString()} like${likes === 1 ? "" : "s"}`}><Emoji e="♥" label="Likes" /> {likes.toLocaleString()}</span>
      <span title={`${comments.toLocaleString()} comment${comments === 1 ? "" : "s"}`}><Emoji e="💬" label="Comments" /> {comments.toLocaleString()}</span>
      {awards != null && awards > 0 && (
        <span title={`${awards.toLocaleString()} award${awards === 1 ? "" : "s"}`}><Emoji e="🎁" label="Awards" /> {awards.toLocaleString()}</span>
      )}
    </div>
  );
}
