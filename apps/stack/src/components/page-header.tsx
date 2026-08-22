import type { ReactNode } from "react";

/**
 * The page title block: serif display H1 (the brand hierarchy - reader and
 * creator pages alike), an optional one-line subtitle, and an optional
 * right-aligned action cluster. Replaces ~10 hand-rolled headers across four
 * different H1 systems.
 */
export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-end justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <h1 className="gf-display text-3xl sm:text-4xl">{title}</h1>
        {subtitle && <p className="text-[var(--gf-muted)] mt-1">{subtitle}</p>}
      </div>
      {action && <div className="flex items-center gap-3 shrink-0">{action}</div>}
    </div>
  );
}
