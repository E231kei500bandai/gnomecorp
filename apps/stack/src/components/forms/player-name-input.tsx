"use client";

import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { searchPlayers, searchUsers, type PlayerHit } from "@/lib/actions/players";
import { McHead } from "@/components/mc-head";

/**
 * User typeahead: a text input that suggests matching users as you type and
 * submits the chosen one unambiguously.
 *
 *  - `search="players"` (default) → linked players by Minecraft name or uuid
 *    (public). `search="users"` → any user by name / uuid / discord / id (admin).
 *  - On PICK it submits the user's id via a hidden field (so the server resolves
 *    to the exact account); on FREE-TYPE it submits the raw text (the server
 *    resolves a name / uuid / discord / id). The field `name` carries that value.
 */
export function PlayerNameInput({
  name,
  placeholder = "Start typing a name",
  defaultValue = "",
  defaultLabel,
  className,
  disabled,
  variant = "mc",
  search = "players",
}: {
  name: string;
  placeholder?: string;
  defaultValue?: string;
  defaultLabel?: string;
  className?: string;
  disabled?: boolean;
  variant?: "mc" | "adm";
  search?: "players" | "users";
}) {
  const [q, setQ] = useState(defaultLabel || defaultValue); // visible text
  const [submitVal, setSubmitVal] = useState(defaultValue); // value actually submitted
  const [hits, setHits] = useState<PlayerHit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = q.trim();
    let alive = true;
    const t = setTimeout(async () => {
      if (term.length < 2) {
        if (alive) setHits([]);
        return;
      }
      try {
        const r = await (search === "users" ? searchUsers(term) : searchPlayers(term));
        if (alive) setHits(r);
      } catch {
        // transient - ignore
      }
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, search]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const pick = (h: PlayerHit) => {
    setQ(h.name); // show the friendly name
    setSubmitVal(h.id); // but submit the exact user id
    setOpen(false);
    setHits([]);
    setActive(-1);
  };

  return (
    <div ref={boxRef} className="relative">
      <input type="hidden" name={name} value={submitVal} />
      <input
        value={q}
        disabled={disabled}
        onChange={(e) => {
          setQ(e.target.value);
          setSubmitVal(e.target.value); // free-typed: submit the raw text; the server resolves it
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!open || hits.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(hits.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            pick(hits[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder={placeholder}
        className={className ?? "gf-input"}
        autoComplete="off"
      />
      {open && hits.length > 0 && (
        <ul
          className={clsx(
            "absolute z-30 left-0 right-0 mt-1 max-h-48 overflow-auto p-1",
            variant === "adm" ? "adm-card" : "gf-card",
          )}
        >
          {hits.map((h, i) => (
            <li key={h.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(h)}
                className={clsx(
                  "w-full flex items-center gap-2 px-2 py-1.5 text-left text-sm",
                  variant === "adm" ? "hover:bg-[var(--adm-surface-2)]" : "hover:bg-[var(--panel-2)]",
                  i === active && (variant === "adm" ? "bg-[var(--adm-surface-2)]" : "bg-[var(--panel-2)]"),
                )}
              >
                <McHead uuid={h.uuid} name={h.name} size={18} />
                <span className="truncate">{h.name}</span>
                {!h.linked && <span className="ml-auto text-[0.6rem] text-[var(--gf-muted)] uppercase">unlinked</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
