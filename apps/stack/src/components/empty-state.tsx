import type { ReactNode } from "react";
import { clsx } from "clsx";

/** The empty-list card (was hand-rolled a dozen times with drifting padding). */
export function EmptyState({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("gf-card p-8 text-center text-[var(--gf-muted)]", className)}>{children}</div>;
}
