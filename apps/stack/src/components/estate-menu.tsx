"use client";

import { useEffect, useRef, useState } from "react";
import { Emoji } from "@/components/emoji";
import { DISCORD_INVITE, SIBLING_SITES } from "@/lib/estate";

/**
 * Estate switcher for the header: one pill that opens a menu of the sibling
 * GnomeCorp sites and the shared Discord, driven by the same SIBLING_SITES list
 * the footer uses. Replaces the older single-site cross-promo pills so every
 * site surfaces the whole estate the same way.
 */
export function EstateMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="GnomeCorp estate sites"
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--gf-border)] px-2.5 py-1 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:border-[var(--gf-primary)] hover:text-[var(--gf-text)]"
      >
        <span aria-hidden><Emoji e="🍄" /></span>
        GnomeCorp
        <span aria-hidden className="text-[var(--gf-faint)]">▾</span>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full z-50 mt-1 min-w-48 rounded-xl border border-[var(--gf-border)] bg-[var(--gf-surface)] p-1 shadow-lg"
        >
          {SIBLING_SITES.map((site) => (
            <a
              key={site.href}
              role="menuitem"
              href={site.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-[var(--gf-text)] hover:bg-[var(--gf-surface-2)]"
            >
              <span aria-hidden><Emoji e={site.emoji} /></span>
              {site.name}
              <span aria-hidden className="ml-auto text-[var(--gf-faint)]">↗</span>
            </a>
          ))}
          <div className="my-1 border-t border-[var(--gf-border)]" />
          <a
            role="menuitem"
            href={DISCORD_INVITE}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-[var(--gf-text)] hover:bg-[var(--gf-surface-2)]"
          >
            Discord
            <span aria-hidden className="ml-auto text-[var(--gf-faint)]">↗</span>
          </a>
        </div>
      )}
    </div>
  );
}
