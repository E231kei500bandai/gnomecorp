import { clsx } from "clsx";
import type { ReactNode } from "react";
import { formatMoney } from "@/lib/money";

export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx("mc-panel p-4", className)}>{children}</div>;
}

export function Inset({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx("mc-inset p-3", className)}>{children}</div>;
}

export function Slot({ className, children }: { className?: string; children?: ReactNode }) {
  return <div className={clsx("mc-slot flex items-center justify-center", className)}>{children}</div>;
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
  const size = As === "h1" ? "text-xl md:text-2xl" : As === "h2" ? "text-base md:text-lg" : "text-sm";
  return <As className={clsx("pixel text-emerald", size, className)}>{children}</As>;
}

/** Money value. Pass a 2dp string (e.g. "162688.10"); rendered grouped with
 *  thousands separators. The leading "$" comes from the `.money` CSS rule. */
export function Money({ amount, className }: { amount: string; className?: string }) {
  return <span className={clsx("money", className)}>{formatMoney(amount)}</span>;
}

export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "good" | "bad" | "gold" }) {
  const cls = {
    muted: "text-muted border-[var(--edge-light)]",
    good: "text-emerald border-[var(--emerald-dark)]",
    bad: "text-redstone border-[var(--redstone-dark)]",
    gold: "text-gold border-[var(--gold-dark)]",
  }[tone];
  return (
    <span className={clsx("pixel text-[0.55rem] px-2 py-1 border-2 uppercase", cls)}>{children}</span>
  );
}
