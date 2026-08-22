import { clsx } from "clsx";
import type { ReactNode } from "react";
import type { AssetKind } from "@/generated/prisma/enums";
import { trackState, type Tone } from "@/lib/plain";

/**
 * Studio console primitives, scoped to the .adm shell in globals.css.
 *
 * Separate from src/components/ui.tsx on purpose. That set is the listener-facing
 * vocabulary at listener-facing sizes; this one is 13px, flat and dense, for a
 * screen showing sixty log rows at once. Both read the same tokens, so they agree
 * on what green means without sharing a component.
 *
 * Type-only imports, so a client component can pull from here too.
 */

export function Section({
  title,
  action,
  children,
  bare,
  className,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  bare?: boolean;
  className?: string;
}) {
  // Boxed sections are panels: the name sits in a strip ON the panel, never as a
  // floating heading above a card.
  if (bare) {
    return (
      <section className={clsx("flex flex-col gap-1.5", className)}>
        {(title || action) && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {title && <h2 className="adm-section-title">{title}</h2>}
            {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
          </div>
        )}
        {children}
      </section>
    );
  }
  return (
    <section className={clsx("adm-card", className)}>
      {(title || action) && (
        <div className="adm-panel-head">
          {title ? <h2 className="adm-section-title">{title}</h2> : <span />}
          {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div className="overflow-hidden">{children}</div>
    </section>
  );
}

export function Kpi({
  label,
  value,
  sub,
  tone,
  big,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "pos" | "neg" | "warn";
  big?: boolean;
}) {
  const t = tone === "pos" ? "adm-pos" : tone === "neg" ? "adm-neg" : tone === "warn" ? "adm-warn" : "";
  return (
    <div className="p-2.5">
      <div className="adm-kpi-label">{label}</div>
      <div className={clsx("adm-num mt-0.5 font-semibold", big ? "text-3xl" : "text-lg", t)}>{value}</div>
      {sub != null && <div className="adm-faint mt-0.5 truncate text-[0.62rem]">{sub}</div>}
    </div>
  );
}

/** One hairline-tiled status strip, not a row of floating stat cards. */
export function KpiGrid({ children, cols = 4 }: { children: ReactNode; cols?: 3 | 4 | 5 | 6 }) {
  const c = {
    3: "sm:grid-cols-3",
    4: "sm:grid-cols-4",
    5: "sm:grid-cols-3 lg:grid-cols-5",
    6: "sm:grid-cols-3 lg:grid-cols-6",
  }[cols];
  return <div className={clsx("adm-tiles grid-cols-2", c)}>{children}</div>;
}

export type PillTone = "pos" | "neg" | "warn";

export function Pill({ children, tone, title }: { children: ReactNode; tone?: PillTone; title?: string }) {
  return (
    <span className={clsx("adm-pill", tone && `adm-pill-${tone}`)} title={title}>
      {children}
    </span>
  );
}

/** Tone per TrackState and JobState. One table, so the review queue,
 *  the cart wall and the job list cannot disagree about what red means. */
const STATE_TONE: Record<string, PillTone | undefined> = {
  READY: "pos",
  IN_ROTATION: "pos",
  APPROVED: "pos",
  DONE: "pos",
  ACTIVE: "pos",
  PENDING_REVIEW: "warn",
  IN_REVIEW: "warn",
  CHANGES_REQUESTED: "warn",
  SCANNING: "warn",
  QUEUED: "warn",
  RUNNING: "warn",
  NEW: "warn",
  SCREENING: "warn",
  RESTING: "warn",
  RIGHTS_HOLD: "neg",
  PULLED: "neg",
  REJECTED: "neg",
  FAILED: "neg",
  QUARANTINED: "neg",
  DELETED: "neg",
};

export function StatePill({ state }: { state: string }) {
  return <Pill tone={STATE_TONE[state]}>{state.toLowerCase().replace(/_/g, " ")}</Pill>;
}

const STATE_DOT: Record<Tone, string> = {
  ok: "var(--adm-pos)",
  attention: "var(--adm-warn)",
  rest: "var(--adm-dim)",
  off: "var(--adm-neg)",
  neutral: "var(--adm-faint)",
};

/** A track's state as a person says it: a dot and a plain word, via plain.ts.
 *  This replaces StatePill on every rebuilt screen. */
export function State({ state }: { state: string }) {
  const s = trackState(state);
  return (
    <span className="adm-state">
      <span className="adm-state-dot" style={{ background: STATE_DOT[s.tone] }} aria-hidden />
      {s.label}
    </span>
  );
}

// --- kind colouring ---
//
// A log of forty one-line rows is unreadable without it. Four families, each with
// one colour: music, talk, imaging, commercial. Everything else is neutral.

const TALK_KINDS = new Set<AssetKind>([
  "SKIT",
  "DJ_SOLO",
  "SONG_INTRO",
  "GENERAL_CHATTER",
  "TIME_OF_DAY",
  "LINK_TO_BREAK",
  "LINK_TO_NEWS",
  "NEWS",
  "MARKET_WRAP",
]);
const IMAGING_KINDS = new Set<AssetKind>(["IDENT", "SWEEPER", "LINER", "JINGLE", "BED", "STINGER", "DROP"]);

export type KindFamily = "music" | "talk" | "imaging" | "spot" | "filler" | "other";

export function kindFamily(kind: AssetKind): KindFamily {
  if (kind === "MUSIC") return "music";
  if (kind === "SPOT" || kind === "PROMO") return "spot";
  if (TALK_KINDS.has(kind)) return "talk";
  if (IMAGING_KINDS.has(kind)) return "imaging";
  if (kind === "EVERGREEN" || kind === "FILLER") return "filler";
  return "other";
}

const FAMILY_COLOUR: Record<KindFamily, string> = {
  music: "var(--gf-primary)",
  talk: "var(--gf-accent)",
  imaging: "var(--gf-ok)",
  spot: "var(--gf-warn)",
  filler: "var(--gf-faint)",
  other: "var(--adm-border-2)",
};

/** The colour rail down the left of a log row. */
export function kindColour(kind: AssetKind): string {
  return FAMILY_COLOUR[kindFamily(kind)];
}

export function KindPill({ kind }: { kind: AssetKind }) {
  return (
    <span
      className="adm-pill"
      style={{
        color: kindColour(kind),
        borderColor: `color-mix(in srgb, ${kindColour(kind)} 40%, transparent)`,
        background: `color-mix(in srgb, ${kindColour(kind)} 10%, transparent)`,
      }}
    >
      {kind.toLowerCase().replace(/_/g, " ")}
    </span>
  );
}

export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto">{children}</div>;
}

export function AdminEmpty({ children }: { children: ReactNode }) {
  return <div className="adm-faint p-6 text-center text-sm">{children}</div>;
}

export function Num({ value, className }: { value: number | string; className?: string }) {
  const s = typeof value === "number" ? String(value) : value;
  const [int, frac] = s.replace("-", "").split(".");
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (
    <span className={clsx("adm-num", className)}>
      {(s.startsWith("-") ? "-" : "") + g + (frac != null ? "." + frac : "")}
    </span>
  );
}

// --- time ---

/**
 * Every clock face in the studio reads station time, not the operator's.
 *
 * Formatting happens on the server with an explicit timeZone, which also removes
 * the hydration mismatch a browser-local toLocaleString would produce on every row.
 */
export function formatStationTime(
  at: Date,
  timezone: string,
  kind: "time" | "second" | "minute" | "datetime" | "date" = "minute",
): string {
  const base: Intl.DateTimeFormatOptions = { timeZone: timezone, hourCycle: "h23" };
  const opts: Intl.DateTimeFormatOptions =
    kind === "time"
      ? { ...base, hour: "2-digit", minute: "2-digit" }
      : kind === "second"
        ? { ...base, hour: "2-digit", minute: "2-digit", second: "2-digit" }
        : kind === "date"
          ? { ...base, year: "numeric", month: "2-digit", day: "2-digit" }
          : kind === "minute"
            ? { ...base, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }
            : { ...base, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" };
  return new Intl.DateTimeFormat("en-GB", opts).format(at);
}

const MIN = 60_000;

/** Coarse relative age. Used on job rows and last-aired columns. */
export function ago(ms: number): string {
  if (ms < 0) return "in " + ago(-ms);
  const mins = Math.floor(ms / MIN);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ${mins % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** m:ss or h:mm:ss, rounding DOWN. An item showing 3:00 with 2.6 seconds left is
 *  what makes an operator miss a post. */
export function timecode(ms: number): string {
  if (!Number.isFinite(ms)) return "0:00";
  const neg = ms < 0;
  const total = Math.floor(Math.abs(ms) / 1000);
  const s = String(total % 60).padStart(2, "0");
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const body = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  return neg ? `-${body}` : body;
}

export function Dur({ ms, className }: { ms: number | null | undefined; className?: string }) {
  if (ms === null || ms === undefined) return <span className="adm-faint">-</span>;
  return <span className={clsx("adm-num", className)}>{timecode(ms)}</span>;
}

/** A number with a decimal place fixed, or a dash. Loudness columns everywhere. */
export function Fixed({ value, digits = 1, suffix = "" }: { value: number | null | undefined; digits?: number; suffix?: string }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return <span className="adm-faint">-</span>;
  return (
    <span className="adm-num">
      {value.toFixed(digits)}
      {suffix}
    </span>
  );
}
