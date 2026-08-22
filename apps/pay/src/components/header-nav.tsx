"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
}

/** Player-header nav: pill links with active highlighting, scrollable on narrow screens. */
export function HeaderNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const best = items
    .filter((i) => path === i.href || path.startsWith(i.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0];

  return (
    <nav className="flex items-center gap-1 overflow-x-auto">
      {items.map((it) => {
        const active = it === best;
        return (
          <Link
            key={it.href}
            href={it.href}
            aria-current={active ? "page" : undefined}
            className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm transition-colors ${
              active
                ? "bg-[color:var(--gf-surface-2)] text-[color:var(--gf-text)]"
                : "text-[color:var(--gf-muted)] hover:bg-[color:var(--gf-surface-2)] hover:text-[color:var(--gf-text)]"
            }`}
          >
            {it.label}
          </Link>
        );
      })}
    </nav>
  );
}
