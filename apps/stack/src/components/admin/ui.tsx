import { clsx } from "clsx";
import Link from "next/link";
import type { ReactNode } from "react";
import { group } from "@/lib/money";

export { statusTone } from "@/lib/admin-status";

/** Money value (already a 2dp string, e.g. "681933.62"). Mono, grouped, with $. */
export function Money({ amount, className }: { amount: string; className?: string }) {
  return <span className={clsx("adm-num", className)}>${group(amount)}</span>;
}

/** Plain grouped number (counts). */
export function Num({ value, className }: { value: number | string; className?: string }) {
  return <span className={clsx("adm-num", className)}>{group(value)}</span>;
}

/** Signed money, colored by sign (+green / -red). */
export function Delta({ amount, className }: { amount: string; className?: string }) {
  const neg = amount.startsWith("-");
  const body = neg ? amount.slice(1) : amount;
  return (
    <span className={clsx("adm-num", neg ? "adm-neg" : "adm-pos", className)}>
      {neg ? "-" : "+"}${group(body)}
    </span>
  );
}

export function Pct({ value, className }: { value: number; className?: string }) {
  return <span className={clsx("adm-num", className)}>{value.toFixed(1)}%</span>;
}

type Tone = "pos" | "neg" | "warn" | "neutral";

export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={clsx("adm-pill", tone === "pos" && "adm-pill-pos", tone === "neg" && "adm-pill-neg", tone === "warn" && "adm-pill-warn")}>
      {children}
    </span>
  );
}

/** A KPI tile: label, big mono value, optional sub. */
export function Kpi({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "pos" | "neg" | "warn";
}) {
  return (
    <div className="adm-card px-3 py-2.5">
      <div className="adm-kpi-label">{label}</div>
      <div
        className={clsx(
          "adm-num text-lg leading-tight mt-1 truncate",
          tone === "pos" && "adm-pos",
          tone === "neg" && "adm-neg",
          tone === "warn" && "adm-warn",
        )}
      >
        {value}
      </div>
      {sub != null && <div className="text-[0.62rem] adm-faint mt-0.5 truncate">{sub}</div>}
    </div>
  );
}

export function KpiGrid({ children, cols = 4 }: { children: ReactNode; cols?: 3 | 4 | 5 | 6 }) {
  const c = { 3: "sm:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4", 5: "sm:grid-cols-3 lg:grid-cols-5", 6: "sm:grid-cols-3 lg:grid-cols-6" }[cols];
  return <div className={clsx("grid grid-cols-2 gap-2", c)}>{children}</div>;
}

/** A titled card section. `right` renders in the header (e.g. counts, filters). */
export function Section({
  title,
  right,
  children,
  className,
  bodyClassName,
}: {
  title?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={clsx("adm-card", className)}>
      {(title || right) && (
        <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-[var(--adm-border)]">
          {title && <h2 className="adm-section-title">{title}</h2>}
          {right && <div className="flex items-center gap-2">{right}</div>}
        </div>
      )}
      <div className={clsx("p-3", bodyClassName)}>{children}</div>
    </section>
  );
}

/** A warn-toned banner card used on the Site control page to flag an active state. */
export function StatusBanner({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx("adm-card border-l-4 p-3", className)} style={{ borderLeftColor: "var(--adm-warn)" }}>
      <span className="adm-warn text-xs font-semibold">{children}</span>
    </div>
  );
}

/** A padded card with an h2 + description, grouping one Site control switch. */
export function SettingsSection({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="adm-card space-y-3 p-5">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="adm-faint mt-1 text-xs">{description}</p>
      </div>
      {children}
    </div>
  );
}

/** Unified empty state. Pass `colSpan` to render an in-table row (auto-centered across
 *  the columns); omit it for a standalone block under a section. */
export function AdminEmpty({ children, colSpan }: { children: ReactNode; colSpan?: number }) {
  if (colSpan != null) {
    return (
      <tr>
        <td colSpan={colSpan} className="adm-dim text-center text-xs py-4">
          {children}
        </td>
      </tr>
    );
  }
  return <p className="adm-dim text-xs">{children}</p>;
}

/** Horizontal-scroll wrapper for dense tables. */
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto -mx-3 -my-3">{children}</div>;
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

/** Simple CSS bar chart for trends. data: [{label, value}], colored bars. */
export function Bars({
  data,
  height = 64,
  tone = "accent",
}: {
  data: { label: string; value: number; title?: string }[];
  height?: number;
  tone?: "accent" | "pos" | "neg";
}) {
  const max = Math.max(1, ...data.map((d) => Math.abs(d.value)));
  const color = tone === "pos" ? "var(--adm-pos)" : tone === "neg" ? "var(--adm-neg)" : "var(--adm-accent)";
  return (
    <div className="flex items-end gap-px" style={{ height }}>
      {data.map((d, i) => (
        <div
          key={i}
          className="flex-1 adm-bar"
          title={d.title ?? `${d.label}: ${d.value}`}
          style={{ height: `${(Math.abs(d.value) / max) * 100}%`, background: d.value < 0 ? "var(--adm-neg)" : color, opacity: 0.85 }}
        />
      ))}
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
          <span className="adm-btn opacity-40 pointer-events-none">Prev</span>
        )}
        {page < totalPages ? (
          <Link href={mk(page + 1)} className="adm-btn">
            Next
          </Link>
        ) : (
          <span className="adm-btn opacity-40 pointer-events-none">Next</span>
        )}
      </div>
    </div>
  );
}
