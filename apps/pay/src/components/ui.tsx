import Link from "next/link";
import type { ReactNode } from "react";
import { formatMoney } from "@/lib/money";

/** Shared player-facing primitives. Every page composes from these so nothing
 *  hand-rolls its own card/header/empty-state/stat vocabulary. */

const WIDTH = { reading: "max-w-2xl", office: "max-w-4xl", wide: "max-w-6xl" } as const;

export function PageShell({ width = "office", children }: { width?: keyof typeof WIDTH; children: ReactNode }) {
  return (
    <main id="main" className={`mx-auto flex w-full ${WIDTH[width]} flex-1 flex-col gap-6 px-4 py-8 sm:px-6`}>
      {children}
    </main>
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

export function Stat({ label, value, sub, tone }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: "primary" }) {
  return (
    <div className="gf-card p-4">
      <div className="text-xs text-[color:var(--gf-muted)]">{label}</div>
      <div className={`mt-0.5 text-2xl font-semibold ${tone === "primary" ? "text-[color:var(--gf-primary)]" : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-[color:var(--gf-faint)]">{sub}</div>}
    </div>
  );
}

/** One place that renders an amount, so no page double-formats a "$". Accepts a raw
 *  numeric value OR an already grouped string (any thousands-separator commas are
 *  stripped first), then formats it once with separators. A value that does not
 *  parse renders verbatim, loudly wrong, never masked as $0.00. */
export function Money({ amount, className = "" }: { amount: string | number; className?: string }) {
  const original = typeof amount === "number" ? String(amount) : (amount ?? "");
  const raw = original.replace(/,/g, "").trim();
  const valid = raw !== "" && Number.isFinite(Number(raw));
  return <span className={`money ${className}`}>{valid ? `$${formatMoney(raw)}` : original}</span>;
}

const STATUS_TONE: Record<string, string> = {
  ACTIVE: "gf-badge-primary",
  SENT: "gf-badge-primary",
  APPROVED: "gf-badge-primary",
  DONE: "gf-badge-primary",
  PENDING: "gf-badge-warn",
  PENDING_REVIEW: "gf-badge-warn",
  QUEUED: "gf-badge-warn",
  OPEN: "gf-badge-warn",
  HELD: "gf-badge-warn",
  NEEDS_RECONCILE: "gf-badge-warn",
  PAUSED: "gf-badge",
  DRAFT: "gf-badge",
  COMPLETED: "gf-badge",
  EXPIRED: "gf-badge",
  REJECTED: "gf-badge-danger",
  FAILED: "gf-badge-danger",
};

/** Player-readable wording for raw status codes; a page can still override via `label`. */
const STATUS_LABEL: Record<string, string> = {
  SENT: "sent",
  PENDING: "processing",
  QUEUED: "queued",
  FAILED: "failed",
  NEEDS_RECONCILE: "settling",
  DONE: "done",
  OPEN: "open",
  EXPIRED: "expired",
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return (
    <span className={`gf-badge ${STATUS_TONE[status] ?? "gf-badge"}`}>
      {label ?? STATUS_LABEL[status] ?? status.toLowerCase().replace(/_/g, " ")}
    </span>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="text-sm text-[color:var(--gf-muted)] hover:text-[color:var(--gf-text)]">
      ← {children}
    </Link>
  );
}
