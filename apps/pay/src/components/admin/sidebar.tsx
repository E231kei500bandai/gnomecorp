"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface AdminNavItem {
  href: string;
  label: string;
  badge?: number;
}

/** Admin console nav. `horizontal` renders the mobile top strip; default is the
 *  left sidebar column. Active = the longest matching href. */
export function AdminSidebar({ items, horizontal = false }: { items: AdminNavItem[]; horizontal?: boolean }) {
  const path = usePathname();
  const best = items
    .filter((i) => path === i.href || path.startsWith(i.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0];

  return (
    <nav className={horizontal ? "flex flex-row gap-1 overflow-x-auto" : "flex flex-col py-2"}>
      {items.map((it) => (
        <Link
          key={it.href}
          href={it.href}
          aria-current={it === best ? "page" : undefined}
          className={`adm-side-link ${it === best ? "active" : ""} ${horizontal ? "whitespace-nowrap rounded border-l-0" : ""}`}
        >
          <span>{it.label}</span>
          {it.badge ? <span className="adm-pill adm-pill-warn">{it.badge}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
