import { clsx } from "clsx";
import Link from "next/link";
import type { ReactNode } from "react";

export { AutoSubmitSelect } from "./auto-submit-select";

/** Admin analyst-console primitives (scoped to the .adm shell). */

export function Section({
  title,
  action,
  right,
  children,
  bare,
  className,
}: {
  title?: ReactNode;
  action?: ReactNode;
  right?: ReactNode; // alias of `action` (fundme port compatibility)
  children: ReactNode;
  bare?: boolean;
  className?: string;
}) {
  const head = action ?? right;
  return (
    <section className={clsx("flex flex-col gap-2", className)}>
      {(title || head) && (
        <div className="flex items-center justify-between gap-3">
          {title && <h2 className="adm-section-title">{title}</h2>}
          {head && <div className="flex items-center gap-2">{head}</div>}
        </div>
      )}
      {bare ? children : <div className="adm-card overflow-hidden">{children}</div>}
    </section>
  );
}

export function Kpi({ label, value, sub, tone }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: "pos" | "neg" | "warn" }) {
  const t = tone === "pos" ? "adm-pos" : tone === "neg" ? "adm-neg" : tone === "warn" ? "adm-warn" : "";
  return (
    <div className="adm-card p-3">
      <div className="adm-kpi-label">{label}</div>
      <div className={`mt-1 text-lg font-semibold adm-num ${t}`}>{value}</div>
      {sub != null && <div className="mt-0.5 truncate text-[0.62rem] adm-faint">{sub}</div>}
    </div>
  );
}

export function KpiGrid({ children, cols = 4 }: { children: ReactNode; cols?: 3 | 4 | 5 | 6 }) {
  const c = { 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-3 lg:grid-cols-5", 6: "sm:grid-cols-3 lg:grid-cols-6" }[cols];
  return <div className={clsx("grid grid-cols-2 gap-2", c)}>{children}</div>;
}

const PILL_TONE: Record<string, "pos" | "neg" | "warn" | ""> = {
  ACTIVE: "pos",
  SENT: "pos",
  APPROVED: "pos",
  PENDING: "warn",
  PENDING_REVIEW: "warn",
  QUEUED: "warn",
  HELD: "warn",
  NEEDS_RECONCILE: "warn",
  OPEN: "warn",
  REJECTED: "neg",
  FAILED: "neg",
  FLAGGED: "neg",
};

export function Pill({ children, tone }: { children: ReactNode; tone?: "pos" | "neg" | "warn" }) {
  const t = tone ? `adm-pill-${tone}` : "";
  return <span className={`adm-pill ${t}`}>{children}</span>;
}

export function StatusPill({ status }: { status: string }) {
  const t = PILL_TONE[status] ?? "";
  return <span className={`adm-pill ${t ? `adm-pill-${t}` : ""}`}>{status.toLowerCase().replace(/_/g, " ")}</span>;
}

export function AdminEmpty({ children }: { children: ReactNode }) {
  return <div className="p-6 text-center text-sm adm-faint">{children}</div>;
}

/** Group the integer part of a numeric string with thousands separators,
 *  preserving sign and any fractional part (no float round-trip). */
export function group(s: string | number): string {
  const str = typeof s === "number" ? String(s) : s;
  const neg = str.startsWith("-");
  const body = neg ? str.slice(1) : str;
  const [int, frac] = body.split(".");
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + g + (frac != null ? "." + frac : "");
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/** Money value (a plain decimal string, e.g. "681933.62"). Mono, grouped, with $.
 *  LOUD on a non-numeric input: renders the raw string in the error tone instead
 *  of masking the bug with $0.00. */
export function Money({ amount, className }: { amount: string; className?: string }) {
  const raw = (amount ?? "").trim();
  if (!NUMERIC.test(raw)) return <span className={clsx("adm-num adm-neg", className)}>{raw || "?"}</span>;
  return <span className={clsx("adm-num", className)}>${group(raw)}</span>;
}

/** Plain grouped number (counts). */
export function Num({ value, className }: { value: number | string; className?: string }) {
  return <span className={clsx("adm-num", className)}>{group(value)}</span>;
}

/** Signed money, colored by sign (+green / -red). Loud on parse failure like Money. */
export function Delta({ amount, className }: { amount: string; className?: string }) {
  const raw = (amount ?? "").trim();
  if (!NUMERIC.test(raw)) return <span className={clsx("adm-num adm-neg", className)}>{raw || "?"}</span>;
  const neg = raw.startsWith("-");
  const body = neg ? raw.slice(1) : raw;
  return (
    <span className={clsx("adm-num", neg ? "adm-neg" : "adm-pos", className)}>
      {neg ? "-" : "+"}${group(body)}
    </span>
  );
}

/** Horizontal-scroll wrapper for dense tables. */
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto">{children}</div>;
}

/** Sortable table header cell. Toggles dir, defaults desc, resets paging. */
export function SortTh({
  label,
  col,
  sp,
  basePath,
  numeric,
}: {
  label: string;
  col: string;
  sp: Record<string, string | undefined>;
  basePath: string;
  numeric?: boolean;
}) {
  const active = sp.sort === col;
  const nextDir = active && sp.dir !== "asc" ? "asc" : "desc";
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (v && k !== "sort" && k !== "dir" && k !== "page") params.set(k, v);
  }
  params.set("sort", col);
  params.set("dir", nextDir);
  return (
    <th className={numeric ? "num" : undefined}>
      <Link href={`${basePath}?${params.toString()}`} className="hover:text-[var(--adm-text)]">
        {label}
        {active && <span className="ml-1">{sp.dir === "asc" ? "↑" : "↓"}</span>}
      </Link>
    </th>
  );
}

/** Simple CSS bar chart for trends. data: [{label, value}], colored bars.
 *
 *  A series containing negatives gets a zero baseline: negative bars hang below it
 *  instead of rising from the floor. Without one, a -500 day and a +500 day drew at
 *  identical height and differed only by colour, so a loss read as a good day at a
 *  glance. An all-positive series keeps the plain full-height rendering. */
export function Bars({
  data,
  height = 64,
  tone = "accent",
  scaleMax,
}: {
  data: { label: string; value: number; title?: string }[];
  height?: number;
  tone?: "accent" | "pos" | "neg";
  /** Shared scale for a small-multiple grid. Without it each chart computes its own
   *  max, which is the same defect that made the split sold/bought panels invert the
   *  comparison they existed to show. */
  scaleMax?: number;
}) {
  const max = Math.max(1, scaleMax ?? 0, ...data.map((d) => Math.abs(d.value)));
  const color = tone === "pos" ? "var(--adm-pos)" : tone === "neg" ? "var(--adm-neg)" : "var(--adm-accent)";
  const signed = data.some((d) => d.value < 0);

  /** Percentage of a track, with a hairline floor. On a shared scale a small series
   *  rounds to zero height and its whole row renders empty, which reads as "no
   *  activity" rather than "small activity". Zero itself still draws nothing. */
  const pct = (v: number, trackPx: number) => {
    if (v === 0) return "0";
    const raw = (Math.abs(v) / max) * 100;
    return `${Math.max(raw, (1.5 / trackPx) * 100).toFixed(4)}%`;
  };

  if (!signed) {
    return (
      <div className="flex items-end gap-px" style={{ height }}>
        {data.map((d, i) => (
          <div
            key={i}
            className="min-w-px flex-1"
            title={d.title ?? `${d.label}: ${d.value}`}
            // Fixed precision: the browser CSSOM rounds long floats, so a raw
            // computed percentage hydration-mismatches against the SSR HTML.
            style={{ height: pct(d.value, height), background: color, opacity: 0.85 }}
          />
        ))}
      </div>
    );
  }

  // Two half-height tracks meeting at a hairline zero rule.
  return (
    <div className="relative flex gap-px" style={{ height }}>
      {data.map((d, i) => (
        <div key={i} className="flex min-w-px flex-1 flex-col" title={d.title ?? `${d.label}: ${d.value}`}>
          <div className="flex h-1/2 items-end">
            {d.value > 0 && (
              <div className="w-full" style={{ height: pct(d.value, height / 2), background: color, opacity: 0.85 }} />
            )}
          </div>
          <div className="h-1/2">
            {d.value < 0 && (
              <div
                className="w-full"
                style={{ height: pct(d.value, height / 2), background: "var(--adm-neg)", opacity: 0.85 }}
              />
            )}
          </div>
        </div>
      ))}
      <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-[color:var(--adm-border)]" />
    </div>
  );
}

/**
 * Two opposing daily series on ONE shared axis: `up` above the zero rule, `down`
 * below it.
 *
 * This replaces a pair of side-by-side `Bars`, which each computed their own max
 * from their own data. On the trade surfaces that meant sold and bought were drawn
 * at independent scales, so a day that bought three times what it sold rendered
 * identically to a day that sold three times what it bought. The comparison is the
 * only reason to show the two together, and separate scales destroyed it.
 *
 * One scale, so bar length is comparable everywhere in the chart, and the net for a
 * day is readable as which side is longer.
 */
export function FlowBars({
  data,
  height = 96,
  upLabel,
  downLabel,
  format = (n: number) => group(Math.round(n)),
}: {
  data: { label: string; up: number; down: number }[];
  height?: number;
  upLabel: string;
  downLabel: string;
  format?: (n: number) => string;
}) {
  const max = Math.max(1, ...data.flatMap((d) => [Math.abs(d.up), Math.abs(d.down)]));
  const half = height / 2;

  /** A shared axis is the point, so no rescaling. But a real outlier can push an
   *  ordinary day below one device pixel, and a day that traded rendering as a day
   *  that did not is a different lie from the one this replaced. Non-zero values
   *  keep a hairline floor; exact figures are on hover. */
  const pct = (v: number, m: number) => {
    if (v === 0) return "0";
    const raw = (Math.abs(v) / m) * 100;
    const floor = (1.5 / half) * 100;
    return `${Math.max(raw, floor).toFixed(4)}%`;
  };

  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[0.62rem]">
        <span className="adm-pos">{upLabel}</span>
        <span className="adm-faint adm-num">peak {format(max)}</span>
        <span className="adm-neg">{downLabel}</span>
      </div>
      <div className="relative flex gap-px" style={{ height }}>
        {data.map((d, i) => (
          <div
            key={i}
            className="flex min-w-px flex-1 flex-col"
            title={`${d.label}\n${upLabel} ${format(d.up)}\n${downLabel} ${format(d.down)}\nnet ${format(d.up - d.down)}`}
          >
            <div className="flex items-end" style={{ height: half }}>
              <div className="w-full" style={{ height: pct(d.up, max), background: "var(--adm-pos)", opacity: 0.85 }} />
            </div>
            <div style={{ height: half }}>
              <div className="w-full" style={{ height: pct(d.down, max), background: "var(--adm-neg)", opacity: 0.85 }} />
            </div>
          </div>
        ))}
        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-[color:var(--adm-border-2)]" />
      </div>
      {data.length > 1 && (
        <div className="mt-1 flex justify-between text-[0.58rem] adm-faint adm-num">
          <span>{data[0].label}</span>
          <span>{data[data.length - 1].label}</span>
        </div>
      )}
    </div>
  );
}

export function Pagination({ page, totalPages, basePath, sp }: { page: number; totalPages: number; basePath: string; sp?: Record<string, string | undefined> }) {
  const mk = (p: number) => {
    const params = new URLSearchParams();
    if (sp) for (const [k, v] of Object.entries(sp)) if (v && k !== "page") params.set(k, v);
    params.set("page", String(p));
    return `${basePath}?${params.toString()}`;
  };
  return (
    <div className="flex items-center justify-between text-xs adm-dim">
      <span>
        Page {page} / {totalPages}
      </span>
      <div className="flex gap-2">
        {page > 1 ? (
          <Link href={mk(page - 1)} className="adm-btn">
            Prev
          </Link>
        ) : (
          <span className="adm-btn pointer-events-none opacity-40">Prev</span>
        )}
        {page < totalPages ? (
          <Link href={mk(page + 1)} className="adm-btn">
            Next
          </Link>
        ) : (
          <span className="adm-btn pointer-events-none opacity-40">Next</span>
        )}
      </div>
    </div>
  );
}
