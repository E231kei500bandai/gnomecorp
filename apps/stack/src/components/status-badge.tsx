import { clsx } from "clsx";

/**
 * The status chips, in one place. Eight page-local implementations had drifted
 * (two disagreed on what color FREE is, one click apart); these helpers keep
 * every domain's tones consistent:
 *   FREE = primary (good news), paid = gold, moderation/failure = danger.
 */

type Tone = "default" | "primary" | "gold" | "danger";

const TONE_CLASS: Record<Tone, string> = {
  default: "",
  primary: "gf-badge-primary",
  gold: "gf-badge-gold",
  danger: "gf-badge-danger",
};

function Badge({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return <span className={clsx("gf-badge", TONE_CLASS[tone], className)}>{label}</span>;
}

/** Publication status (ACTIVE / PAUSED / ARCHIVED / SUSPENDED / PENDING_REVIEW). */
export function PubStatusBadge({ status, className }: { status: string; className?: string }) {
  const tone: Tone =
    status === "ACTIVE" ? "primary" : status === "SUSPENDED" ? "danger" : status === "PENDING_REVIEW" ? "gold" : "default";
  return <Badge tone={tone} label={status.replace("_", " ").toLowerCase()} className={className} />;
}

/** Post lifecycle status (DRAFT / PENDING_REVIEW / SCHEDULED / PUBLISHED). */
export function PostStatusBadge({ status, className }: { status: string; className?: string }) {
  const label =
    status === "DRAFT" ? "Draft" : status === "PENDING_REVIEW" ? "In review" : status === "SCHEDULED" ? "Scheduled" : "Published";
  return <Badge tone={status === "PUBLISHED" ? "primary" : "gold"} label={label} className={className} />;
}

/** Post visibility (FREE / PAID / TIER). FREE is the primary (good-news) tone everywhere. */
export function VisibilityBadge({ visibility, className }: { visibility: string; className?: string }) {
  return <Badge tone={visibility === "FREE" ? "primary" : "gold"} label={visibility.toLowerCase()} className={className} />;
}

/** Money-out status (withdrawals, payouts): SENT good, in-flight gold, failed danger. */
export function PayoutStatusBadge({ status, className }: { status: string; className?: string }) {
  const tone: Tone = status === "SENT" ? "primary" : status === "PENDING" || status === "NEEDS_RECONCILE" ? "gold" : "danger";
  const label = status === "NEEDS_RECONCILE" || status === "PENDING" ? "processing" : status.replace("_", " ").toLowerCase();
  return <Badge tone={tone} label={label} className={className} />;
}

/** Subscription status (ACTIVE / PAST_DUE / EXPIRED / CANCELED). */
export function SubStatusBadge({ status, className }: { status: string; className?: string }) {
  const tone: Tone = status === "ACTIVE" ? "primary" : status === "PAST_DUE" ? "gold" : "default";
  return <Badge tone={tone} label={status.replace("_", " ").toLowerCase()} className={className} />;
}
