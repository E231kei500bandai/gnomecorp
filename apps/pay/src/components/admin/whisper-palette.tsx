"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * The palette and the keyboard model.
 *
 * Every binding here has a visible control elsewhere on the page; nothing is
 * keyboard-only. The keyboard is a shortcut for a reader who already knows where they
 * are going, never the only way to get somewhere.
 *
 * Deliberately a small client island rather than a client-side router: the surfaces
 * are server-rendered and their state lives in the URL, so navigation is the whole
 * interaction model and there is nothing else to synchronise.
 */

interface Target {
  label: string;
  href: string;
  hint?: string;
}

const AREAS: Target[] = [
  { label: "Desk", href: "/admin/whisper", hint: "g d" },
  { label: "Findings", href: "/admin/whisper/findings", hint: "g f" },
  { label: "Explore", href: "/admin/whisper/explore", hint: "g e" },
  { label: "Ledger", href: "/admin/whisper/txns", hint: "g l" },
  { label: "Board", href: "/admin/whisper/board", hint: "g b" },
  { label: "Cash", href: "/admin/whisper/week" },
  { label: "Trade", href: "/admin/whisper/trade" },
  { label: "Counterparties", href: "/admin/whisper/counterparties" },
  { label: "Recurring", href: "/admin/whisper/recurring" },
  { label: "Ads", href: "/admin/whisper/ads" },
  { label: "Coverage", href: "/admin/whisper/coverage", hint: "g c" },
];

const FORMS: Target[] = [
  { label: "Rank by counterparty", href: "/admin/whisper/explore?form=rank&dim=counterparty" },
  { label: "Rank by item", href: "/admin/whisper/explore?form=rank&dim=item" },
  { label: "Cross-tab class by trade kind", href: "/admin/whisper/explore?form=pivot&dim=class&col=tradeKind" },
  { label: "Series split by class", href: "/admin/whisper/explore?form=series&split=class" },
  { label: "What moved", href: "/admin/whisper/explore?form=explain" },
  { label: "Change by counterparty", href: "/admin/whisper/explore?form=delta&dim=counterparty" },
  { label: "Bridge by class", href: "/admin/whisper/explore?form=bridge&dim=class" },
  { label: "Dormant signs", href: "/admin/whisper/board?view=dormant" },
  { label: "Unlisted fills", href: "/admin/whisper/board?view=unlisted" },
];

const GO_KEYS: Record<string, string> = {
  d: "/admin/whisper",
  f: "/admin/whisper/findings",
  e: "/admin/whisper/explore",
  l: "/admin/whisper/txns",
  b: "/admin/whisper/board",
  c: "/admin/whisper/coverage",
};

export function WhisperPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [needle, setNeedle] = useState("");
  const [cursor, setCursor] = useState(0);
  const pendingGo = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const targets = useMemo(() => {
    const all = [...AREAS, ...FORMS];
    const n = needle.trim().toLowerCase();
    if (!n) return all;
    return all.filter((t) => t.label.toLowerCase().includes(n));
  }, [needle]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      // Never steal a keystroke from something the reader is typing into. Without this
      // the palette opens in the middle of a memo search.
      const typing =
        el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);

      if (open) {
        if (e.key === "Escape") {
          setOpen(false);
          pendingGo.current = false;
        }
        return;
      }
      if (typing) return;

      if (e.key === "?" || (e.key === "k" && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        setOpen(true);
        setNeedle("");
        setCursor(0);
        return;
      }
      if (e.key === "g") {
        pendingGo.current = true;
        return;
      }
      if (pendingGo.current) {
        const dest = GO_KEYS[e.key];
        pendingGo.current = false;
        if (dest) {
          e.preventDefault();
          router.push(dest);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, router]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="adm-btn" title="palette, or press ?">
        Go
      </button>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-16"
      onClick={() => setOpen(false)}
      role="presentation"
    >
      <div className="adm-card w-full max-w-xl overflow-hidden" onClick={(e) => e.stopPropagation()} role="presentation">
        <input
          ref={inputRef}
          value={needle}
          onChange={(e) => {
            setNeedle(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setCursor((c) => Math.min(targets.length - 1, c + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((c) => Math.max(0, c - 1));
            } else if (e.key === "Enter" && targets[cursor]) {
              e.preventDefault();
              setOpen(false);
              router.push(targets[cursor].href);
            }
          }}
          placeholder="where to"
          className="adm-input w-full rounded-none border-0 border-b border-[color:var(--adm-border)] px-3 py-2"
        />
        <ul className="max-h-80 overflow-auto">
          {targets.map((t, i) => (
            <li key={t.href}>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  router.push(t.href);
                }}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm ${
                  i === cursor ? "bg-[color:var(--adm-surface-2)] text-[color:var(--adm-text)]" : "adm-dim"
                }`}
              >
                <span>{t.label}</span>
                {t.hint && <span className="text-[0.62rem] adm-faint">{t.hint}</span>}
              </button>
            </li>
          ))}
          {targets.length === 0 && <li className="px-3 py-2 text-sm adm-faint">nothing matches</li>}
        </ul>
        <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
          ? opens this · g then d f e l b c jumps · every one of these is also a link on the page
        </div>
      </div>
    </div>
  );
}
