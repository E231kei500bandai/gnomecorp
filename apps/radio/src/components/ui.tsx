import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import type { AssetKind } from "@/generated/prisma/enums";

/**
 * The shared primitives. Every page composes from these so nothing hand-rolls its
 * own card, header, empty state or table vocabulary and the station stays one
 * product rather than fourteen screens that nearly match.
 *
 * Type-only imports here: this module is rendered from both server and client
 * components and must stay free of anything server-only.
 */

const WIDTH = { reading: "max-w-2xl", office: "max-w-4xl", wide: "max-w-6xl", full: "max-w-none" } as const;

export function PageShell({ width = "office", children }: { width?: keyof typeof WIDTH; children: ReactNode }) {
  return (
    // A container, not a landmark. The single <main id="main"> lives in layout.tsx,
    // because a page and its loading fallback are both mounted while an hour streams
    // and two of them would collide on the id.
    <div className={`mx-auto flex w-full ${WIDTH[width]} flex-1 flex-col gap-6 px-4 py-8 sm:px-6`}>
      {children}
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="gf-display text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[color:var(--gf-muted)]">{subtitle}</p>}
      </div>
      {action && <div className="flex items-center gap-2">{action}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`gf-card p-5 ${className}`}>{children}</div>;
}

export function EmptyState({ title, hint, action }: { title: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="gf-card flex flex-col items-center gap-3 p-8 text-center">
      <p className="font-medium">{title}</p>
      {hint && <p className="max-w-md text-sm text-[color:var(--gf-muted)]">{hint}</p>}
      {action}
    </div>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "primary" | "warn" | "danger";
}) {
  const toneClass =
    tone === "primary"
      ? "text-[color:var(--gf-primary)]"
      : tone === "warn"
        ? "text-[color:var(--gf-warn)]"
        : tone === "danger"
          ? "text-[color:var(--gf-danger)]"
          : "";
  return (
    <div className="gf-card p-4">
      <div className="text-xs text-[color:var(--gf-muted)]">{label}</div>
      <div className={`gf-num mt-0.5 text-2xl font-semibold ${toneClass}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-[color:var(--gf-faint)]">{sub}</div>}
    </div>
  );
}

// --- Buttons ---

type ButtonVariant = "default" | "primary" | "danger" | "ghost";
type ButtonSize = "sm" | "md" | "lg";

const VARIANT: Record<ButtonVariant, string> = {
  default: "",
  primary: "gf-btn-primary",
  danger: "gf-btn-danger",
  ghost: "gf-btn-ghost",
};
const SIZE: Record<ButtonSize, string> = { sm: "gf-btn-sm", md: "", lg: "gf-btn-lg" };

/** Class string for the cases that cannot use the components (a bare <input
 *  type="submit">, a third-party trigger). */
export function buttonClass(variant: ButtonVariant = "default", size: ButtonSize = "md", extra = ""): string {
  return ["gf-btn", VARIANT[variant], SIZE[size], extra].filter(Boolean).join(" ");
}

export function Button({
  variant = "default",
  size = "md",
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button {...props} className={buttonClass(variant, size, className)} />;
}

export function ButtonLink({
  href,
  variant = "default",
  size = "md",
  className = "",
  children,
}: {
  href: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={buttonClass(variant, size, className)}>
      {children}
    </Link>
  );
}

// --- Badges ---

type BadgeTone = "neutral" | "primary" | "accent" | "ok" | "warn" | "danger" | "onair";

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: "",
  primary: "gf-badge-primary",
  accent: "gf-badge-accent",
  ok: "gf-badge-ok",
  warn: "gf-badge-warn",
  danger: "gf-badge-danger",
  onair: "gf-badge-onair",
};

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={`gf-badge ${BADGE_TONE[tone]}`}>{children}</span>;
}

/** Tone per TrackState and per job state, so a queue and a library list agree on
 *  what green means. Anything unmapped renders neutral rather than guessing. */
const STATUS_TONE: Record<string, BadgeTone> = {
  READY: "ok",
  IN_ROTATION: "ok",
  APPROVED: "ok",
  DONE: "ok",
  ACTIVE: "ok",
  PENDING_REVIEW: "warn",
  IN_REVIEW: "warn",
  CHANGES_REQUESTED: "warn",
  SCANNING: "warn",
  QUEUED: "warn",
  RUNNING: "warn",
  NEW: "warn",
  SCREENING: "warn",
  SCHEDULED: "primary",
  UPLOADING: "neutral",
  UPLOADED: "neutral",
  DRAFT: "neutral",
  RESTING: "neutral",
  RETIRED: "neutral",
  WITHDRAWN: "neutral",
  AIRED: "neutral",
  RIGHTS_HOLD: "danger",
  PULLED: "danger",
  REJECTED: "danger",
  FAILED: "danger",
  QUARANTINED: "danger",
  DELETED: "danger",
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{label ?? status.toLowerCase().replace(/_/g, " ")}</Badge>;
}

/** Talk, music, imaging and commercial read differently at a glance in a log that
 *  is 40 rows of one-line items. */
const TALK_KINDS = new Set<AssetKind>([
  "SKIT",
  "DJ_SOLO",
  "SONG_INTRO",
  "GENERAL_CHATTER",
  "TIME_OF_DAY",
  "LINK_TO_BREAK",
  "LINK_TO_NEWS",
  "NEWS",
  "MARKET_WRAP",
]);
const IMAGING_KINDS = new Set<AssetKind>(["IDENT", "SWEEPER", "LINER", "JINGLE", "BED", "STINGER", "DROP"]);

export function kindTone(kind: AssetKind): BadgeTone {
  if (kind === "MUSIC") return "primary";
  if (kind === "SPOT" || kind === "PROMO") return "warn";
  if (TALK_KINDS.has(kind)) return "accent";
  if (IMAGING_KINDS.has(kind)) return "ok";
  return "neutral";
}

export function KindBadge({ kind }: { kind: AssetKind }) {
  return <Badge tone={kindTone(kind)}>{kind.toLowerCase().replace(/_/g, " ")}</Badge>;
}

// --- Radio-specific readouts ---

/** m:ss, or h:mm:ss past an hour. Rounds down, because an item showing 3:00 when
 *  2.6 seconds remain is what makes an operator miss a post. */
export function formatTimecode(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function TimeCode({ ms, className = "" }: { ms: number; className?: string }) {
  return <span className={`gf-timecode ${className}`}>{formatTimecode(ms)}</span>;
}

/** Progress through an item, a budget, or a queue. `postMs` draws the post marker. */
export function Meter({ value, max, postMs }: { value: number; max: number; postMs?: number }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const postPct = postMs && max > 0 ? Math.min(100, Math.max(0, (postMs / max) * 100)) : null;
  return (
    <div className="relative">
      <div className="gf-meter">
        <div className="gf-meter-fill" style={{ width: `${pct}%` }} />
      </div>
      {postPct !== null && <div className="gf-meter-post" style={{ left: `${postPct}%` }} />}
    </div>
  );
}

export function OnAirLamp({ live, label }: { live: boolean; label?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs text-[color:var(--gf-muted)]">
      <span className={`gf-lamp ${live ? "gf-lamp-live" : ""}`} aria-hidden />
      {label ?? (live ? "On air" : "Off air")}
    </span>
  );
}

// --- Layout helpers ---

/** Card-wrapped table that scrolls horizontally on its own. A log row carries eight
 *  columns and must never make the page scroll sideways. */
export function TableShell({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`gf-card overflow-x-auto ${className}`}>
      <table className="gf-table">{children}</table>
    </div>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="gf-label" title={hint}>
        {label}
        {hint ? " ?" : ""}
      </span>
      {children}
    </label>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-sm text-[color:var(--gf-muted)] hover:text-[color:var(--gf-text)]">
      ← {children}
    </Link>
  );
}
