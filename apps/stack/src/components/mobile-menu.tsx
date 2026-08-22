"use client";

import { useState } from "react";

/**
 * Small-screen disclosure for the header: the nav links, settings, cross-promo
 * pills, and sign-out collapse in here below `sm` so the sticky header stays one
 * row. The server header renders the actual links as children; any click inside
 * closes the panel.
 */
export function MobileMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="sm:hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpen((o) => !o)}
        className="gf-btn px-3! py-1.5! text-base leading-none"
      >
        {open ? "✕" : "☰"}
      </button>
      {open && (
        <div
          className="absolute left-0 right-0 top-full border-b border-[var(--gf-border)] bg-[var(--gf-surface)] shadow-lg"
          onClick={() => setOpen(false)}
        >
          <nav className="px-4 py-3 flex flex-col gap-1 text-base">{children}</nav>
        </div>
      )}
    </div>
  );
}
