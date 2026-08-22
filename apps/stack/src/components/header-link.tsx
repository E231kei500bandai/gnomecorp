"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";
import type { ReactNode } from "react";

/** Header nav pill with a current-route state (you can tell where you are). */
export function HeaderLink({ href, children, accent }: { href: string; children: ReactNode; accent?: boolean }) {
  const path = usePathname();
  const active = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={clsx(
        "rounded-full px-2.5 py-1.5 font-medium transition-colors hover:bg-[var(--gf-surface-2)]",
        active && "bg-[var(--gf-surface-2)]",
        accent ? "text-[var(--gf-accent-ink)]" : "text-[var(--gf-text)]",
      )}
    >
      {children}
    </Link>
  );
}
