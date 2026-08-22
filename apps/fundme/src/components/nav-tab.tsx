"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";

/** A beveled, MC-styled header nav tab that highlights when it's the current page. */
export function NavTab({
  href,
  icon,
  gold = false,
  children,
}: {
  href: string;
  icon?: string;
  gold?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const active = pathname === href || (href !== "/" && (pathname?.startsWith(href + "/") ?? false));
  return (
    <Link href={href} className={clsx("mc-nav", gold && "mc-nav-gold", active && "mc-nav-active")}>
      {icon && <span aria-hidden>{icon}</span>}
      <span>{children}</span>
    </Link>
  );
}
