import { Emoji } from "@/components/emoji";

/**
 * Public moderation label for a publication an admin flagged as a poster of AI slop.
 * Flags the publication, not the specific post it sits on.
 */
export function AiSlopBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`gf-badge gf-badge-danger ${className}`}
      title="This publication has been flagged as having likely posted AI generated slop. This does not reflect a judgement on individual posts."
    >
      <Emoji e="🤖" /> AI slop
    </span>
  );
}
