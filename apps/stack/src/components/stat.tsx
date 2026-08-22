import type { ReactNode } from "react";
import { clsx } from "clsx";

/**
 * One stat tile (label over value) - previously five hand-rolled variants.
 * `card` for standalone tiles, `inset` for tiles inside a card, `bare` for
 * tiles inside an already-inset grid.
 */
export function Stat({
  label,
  value,
  children,
  variant = "inset",
  accent = false,
  danger = false,
}: {
  label: string;
  /** Plain-text value; use children for rich values (Money etc.). */
  value?: string;
  children?: ReactNode;
  variant?: "card" | "inset" | "bare";
  accent?: boolean;
  danger?: boolean;
}) {
  const box = variant === "card" ? "gf-card p-4" : variant === "inset" ? "gf-inset p-3" : "min-w-0";
  return (
    <div className={box}>
      <div className="gf-label">{label}</div>
      <div className={clsx("font-bold tabular-nums truncate", accent && "text-[var(--gf-primary-dark)]", danger && "text-[var(--gf-danger)]")}>
        {children ?? value}
      </div>
    </div>
  );
}
