import type { ReactNode } from "react";
import { clsx } from "clsx";

/**
 * The page container. Seven ad-hoc max-widths collapse to three:
 *   reading - lists and articles (inbox, library, wallet, leaderboards)
 *   office  - creator/management surfaces (Studio, dashboards)
 *   wide    - browse grids (home results, /posts)
 */
const WIDTHS = {
  reading: "max-w-3xl",
  office: "max-w-4xl",
  wide: "max-w-6xl",
} as const;

export function PageShell({
  width = "reading",
  className,
  children,
}: {
  width?: keyof typeof WIDTHS;
  className?: string;
  children: ReactNode;
}) {
  return <div className={clsx(WIDTHS[width], "mx-auto px-4 py-8", className)}>{children}</div>;
}
