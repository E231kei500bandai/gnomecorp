"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface StudioNavItem {
  href: string;
  label: string;
  /** Count worth acting on. Rendered only when non-zero. */
  badge?: number;
  /** Route prefixes this destination owns. Defaults to [href]. */
  match?: string[];
}

/**
 * The studio nav: four destinations on one bar, no rail, no groups. Each
 * destination owns a set of route prefixes (Library owns ingest, QC and review),
 * and active is the destination holding the LONGEST matching prefix, so
 * /admin/log lights Console and /admin/library/[id] lights Library.
 */
export function StudioNav({ items }: { items: StudioNavItem[] }) {
  const path = usePathname();

  let active: StudioNavItem | undefined;
  let best = -1;
  for (const it of items) {
    for (const p of it.match ?? [it.href]) {
      if ((path === p || path.startsWith(p + "/")) && p.length > best) {
        best = p.length;
        active = it;
      }
    }
  }

  return (
    <nav className="adm-tabs">
      {items.map((it) => (
        <Link
          key={it.href}
          href={it.href}
          aria-current={it === active ? "page" : undefined}
          className={`adm-tab ${it === active ? "active" : ""}`}
        >
          <span>{it.label}</span>
          {it.badge ? <span className="adm-pill adm-pill-warn">{it.badge}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
