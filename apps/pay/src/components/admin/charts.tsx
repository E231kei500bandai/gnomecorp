import type { ReactNode } from "react";

/**
 * Chart primitives, drawn as SVG.
 *
 * The div-per-bar approach that came before this emitted one element per data point,
 * and a page showing two dozen 90-day panels is three thousand nodes the browser has
 * to lay out. One SVG path per series is a single node, scales to any density, and
 * lets a bar keep a hairline at zero height without a percentage floor hack.
 *
 * Every one of these is deliberately static: no tooltips beyond a title, no animation,
 * no interaction. The interaction model in this area is the URL.
 */

/** Fixed precision on every emitted coordinate. The browser CSSOM rounds long floats,
 *  so a raw computed number hydration-mismatches against the server's HTML. */
const n = (v: number) => (Number.isFinite(v) ? v.toFixed(3) : "0");

export function Spark({
  values,
  width = 160,
  height = 28,
  max,
  tone = "accent",
  title,
}: {
  values: number[];
  width?: number;
  height?: number;
  /** Shared scale across panels. Omit to normalise to this series alone. */
  max?: number;
  tone?: "accent" | "pos" | "neg";
  title?: string;
}) {
  if (values.length === 0) return <svg width={width} height={height} aria-hidden />;
  const scale = Math.max(1e-9, max ?? Math.max(...values.map(Math.abs)));
  const signed = values.some((v) => v < 0);
  const mid = signed ? height / 2 : height;
  const unit = signed ? height / 2 : height;
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const y = (v: number) => mid - (v / scale) * unit;

  const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${n(i * step)},${n(y(v))}`).join(" ");
  const area = `${line} L${n((values.length - 1) * step)},${n(mid)} L0,${n(mid)} Z`;
  const color = tone === "pos" ? "var(--adm-pos)" : tone === "neg" ? "var(--adm-neg)" : "var(--adm-accent)";

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img">
      {title && <title>{title}</title>}
      {signed && <line x1="0" y1={n(mid)} x2={n(width)} y2={n(mid)} stroke="var(--adm-border)" strokeWidth="1" />}
      <path d={area} fill={color} opacity="0.18" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * A distribution in two panels: how many rows, and how much money.
 *
 * Both, always. A count-only histogram inverts the picture on this corpus, where the
 * smallest bins hold almost every row and almost none of the money.
 */
export function DistBars({
  bins,
  height = 90,
}: {
  bins: { lo: number; hi: number; rows: number; gross: string }[];
  height?: number;
}) {
  if (bins.length === 0) return null;
  const maxRows = Math.max(1, ...bins.map((b) => b.rows));
  const maxGross = Math.max(1, ...bins.map((b) => Math.abs(Number(b.gross))));
  const fmt = (v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {(
        [
          { label: "Postings", pick: (b: (typeof bins)[number]) => b.rows, max: maxRows, tone: "var(--adm-accent)" },
          {
            label: "Money",
            pick: (b: (typeof bins)[number]) => Math.abs(Number(b.gross)),
            max: maxGross,
            tone: "var(--adm-pos)",
          },
        ] as const
      ).map((panel) => (
        <div key={panel.label} className="flex flex-col gap-1">
          <div className="text-[0.62rem] uppercase tracking-wide adm-faint">{panel.label}</div>
          <div className="flex items-end gap-1" style={{ height }}>
            {bins.map((b) => {
              const v = panel.pick(b);
              // A non-empty bin never draws as nothing. Zero still draws nothing.
              const h = v === 0 ? 0 : Math.max(2, (v / panel.max) * height);
              return (
                <div
                  key={`${b.lo}`}
                  className="flex-1"
                  style={{ height: n(h) + "px", background: panel.tone, opacity: 0.8 }}
                  title={`${fmt(b.lo)} to ${fmt(b.hi)}: ${b.rows} postings, ${b.gross}`}
                />
              );
            })}
          </div>
          <div className="flex gap-1 text-[0.55rem] adm-faint">
            {bins.map((b) => (
              <div key={`${b.lo}l`} className="flex-1 text-center">
                {fmt(b.lo)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** A cumulative share curve with the half and four-fifths crossings marked. */
export function ConcentrationCurve({
  curve,
  keysTo50,
  keysTo80,
  width = 320,
  height = 120,
}: {
  curve: { key: string; cumulative: number }[];
  keysTo50: number;
  keysTo80: number;
  width?: number;
  height?: number;
}) {
  if (curve.length === 0) return null;
  const step = curve.length > 1 ? width / (curve.length - 1) : width;
  const y = (c: number) => height - c * height;
  const path = curve.map((p, i) => `${i === 0 ? "M" : "L"}${n(i * step)},${n(y(p.cumulative))}`).join(" ");

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img">
      <title>{`${keysTo50} keys carry half, ${keysTo80} carry four fifths`}</title>
      {[0.5, 0.8].map((level) => (
        <line
          key={level}
          x1="0"
          y1={n(y(level))}
          x2={n(width)}
          y2={n(y(level))}
          stroke="var(--adm-border-2)"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
      ))}
      {[
        { at: keysTo50, level: 0.5 },
        { at: keysTo80, level: 0.8 },
      ].map((mark) => (
        <line
          key={mark.level}
          x1={n((mark.at - 1) * step)}
          y1={n(height)}
          x2={n((mark.at - 1) * step)}
          y2={n(y(mark.level))}
          stroke="var(--adm-warn)"
          strokeWidth="1"
        />
      ))}
      <path d={path} fill="none" stroke="var(--adm-accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * A dot strip at each distinct unit price, sized by leg count.
 *
 * Replaces quantiles outright: most traded items carry exactly one distinct unit
 * price, so a p50 and a p90 over that set are the same number.
 */
export function RungStrip({
  points,
  width = 320,
  height = 40,
}: {
  points: { unitPrice: string; legs: number; units: number; side: "intake" | "sale" | "both" }[];
  width?: number;
  height?: number;
}) {
  if (points.length === 0) return null;
  const prices = points.map((p) => Number(p.unitPrice));
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const span = Math.max(1e-9, hi - lo);
  const maxLegs = Math.max(1, ...points.map((p) => p.legs));
  const color = { intake: "var(--adm-neg)", sale: "var(--adm-pos)", both: "var(--adm-warn)" } as const;

  return (
    <div className="flex flex-col gap-0.5">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img">
        <line x1="0" y1={n(height / 2)} x2={n(width)} y2={n(height / 2)} stroke="var(--adm-border)" strokeWidth="1" />
        {points.map((p) => (
          <circle
            key={p.unitPrice}
            cx={n(hi === lo ? width / 2 : ((Number(p.unitPrice) - lo) / span) * width)}
            cy={n(height / 2)}
            r={n(3 + (p.legs / maxLegs) * 7)}
            fill={color[p.side]}
            opacity="0.65"
          >
            <title>{`${p.unitPrice}: ${p.legs} legs, ${p.units} units, ${p.side}`}</title>
          </circle>
        ))}
      </svg>
      <div className="flex justify-between text-[0.6rem] tabular-nums adm-faint">
        <span>{lo}</span>
        <span>
          {points.length} distinct {points.length === 1 ? "price" : "prices"}
        </span>
        <span>{hi}</span>
      </div>
    </div>
  );
}

/**
 * A unit price, padded to six decimals with the insignificant tail dimmed.
 *
 * NEVER routed through the money formatter. unitPrice is Decimal(18,6): 791 prod rows
 * need more than two decimals and 28 would round to 0.00, which is the banned zero
 * fallback arriving through a helper that looks correct.
 */
export function UnitPrice({ value }: { value: string | null }) {
  if (value === null || value === "") return <span className="adm-faint">-</span>;
  const num = Number(value);
  if (!Number.isFinite(num)) return <span>{value}</span>;
  const full = num.toFixed(6);
  const [whole, frac] = full.split(".");
  const significant = frac.replace(/0+$/, "");
  const padding = frac.slice(significant.length);
  return (
    <span className="tabular-nums">
      {whole}
      {(significant || padding) && "."}
      {significant}
      <span className="adm-faint">{padding}</span>
    </span>
  );
}

/** A heatmap cell's background. Sequential single-hue ramp: a diverging one would
 *  imply a meaningful midpoint that a gross figure does not have. */
export function heatFill(value: number, min: number, max: number): string {
  if (!Number.isFinite(value) || max === min) return "transparent";
  const t = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return `color-mix(in srgb, var(--adm-accent) ${(t * 70).toFixed(1)}%, transparent)`;
}

export function ChartFrame({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[0.62rem] uppercase tracking-wide adm-faint">{title}</div>
      {children}
      {note && <div className="text-[0.6rem] adm-faint">{note}</div>}
    </div>
  );
}
