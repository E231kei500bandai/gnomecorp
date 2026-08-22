"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";

export interface NavItem {
  href: string;
  label: string;
  badge?: number;
}

export function AdminSidebar({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <aside className="adm-side md:w-52 md:shrink-0 md:h-screen md:flex md:flex-col">
      <div className="hidden md:block px-3.5 py-3 border-b border-[var(--adm-border)]">
        <div className="text-sm font-semibold tracking-tight">GnomeFundMe</div>
        <div className="adm-faint text-[0.6rem] uppercase tracking-wider">Operator console</div>
      </div>
      <nav className="flex md:flex-col overflow-x-auto md:overflow-y-auto py-0 md:py-2 flex-1">
        {items.map((it) => {
          const active = it.href === "/admin" ? path === "/admin" : path.startsWith(it.href);
          return (
            <Link key={it.href} href={it.href} className={clsx("adm-side-link shrink-0", active && "active")}>
              <span>{it.label}</span>
              {it.badge ? <span className="adm-pill adm-pill-warn">{it.badge}</span> : null}
            </Link>
          );
        })}
      </nav>
      <div className="hidden md:block px-3.5 py-2 border-t border-[var(--adm-border)] text-[0.62rem]">
        <Link href="/" className="adm-link">
          ← Player site
        </Link>
      </div>
    </aside>
  );
}
