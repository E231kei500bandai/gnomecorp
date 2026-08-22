"use client";

import { useSyncExternalStore } from "react";
import { subscribeTheme, getThemePref, getServerThemePref, setThemePref, type ThemePref } from "@/lib/theme-store";

const OPTIONS: { value: ThemePref; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Light / dark / follow-system picker. Per-browser (localStorage), applies instantly. */
export function ThemeControl() {
  const pref = useSyncExternalStore(subscribeTheme, getThemePref, getServerThemePref);
  return (
    <div className="inline-flex rounded-full border border-[var(--gf-border-2)] p-0.5 text-sm" role="group" aria-label="Theme">
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => setThemePref(o.value)}
          aria-pressed={pref === o.value}
          className={
            pref === o.value
              ? "rounded-full px-3 py-1 font-medium bg-[var(--gf-primary)] text-white"
              : "rounded-full px-3 py-1 font-medium text-[var(--gf-muted)] hover:text-[var(--gf-text)] transition"
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
