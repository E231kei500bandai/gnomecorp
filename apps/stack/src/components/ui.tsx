import { clsx } from "clsx";
import type { ReactNode } from "react";
import { formatMoney } from "@/lib/money";

/** Small shared primitives in the gf design language (the mc-ui casino kit is gone). */

export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx("gf-card p-4", className)}>{children}</div>;
}

export function Inset({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx("gf-inset p-3", className)}>{children}</div>;
}

export function Heading({
  children,
  className,
  as: As = "h1",
}: {
  children: ReactNode;
  className?: string;
  as?: "h1" | "h2" | "h3";
}) {
  const size = As === "h1" ? "text-3xl font-extrabold" : As === "h2" ? "font-bold text-lg" : "font-semibold";
  return <As className={clsx(size, className)}>{children}</As>;
}

/** Money value. Pass a 2dp string (e.g. "162688.10"); rendered grouped with
 *  thousands separators. The leading "$" comes from the `.money` CSS rule. */
export function Money({ amount, className }: { amount: string; className?: string }) {
  return <span className={clsx("money", className)}>{formatMoney(amount)}</span>;
}

/** Status chip on the money pages. */
export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "good" | "bad" | "gold" }) {
  const cls = {
    muted: "",
    good: "gf-badge-primary",
    bad: "gf-badge-danger",
    gold: "gf-badge-gold",
  }[tone];
  return <span className={clsx("gf-badge", cls)}>{children}</span>;
}
