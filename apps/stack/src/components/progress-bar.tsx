/** Funding progress bar. `pct` is 0..100, or null for open-ended campaigns. */
export function ProgressBar({ pct }: { pct: number | null }) {
  const width = pct == null ? 100 : Math.max(2, Math.min(100, pct));
  return (
    <div
      className="gf-progress"
      role="progressbar"
      aria-valuenow={pct ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="gf-progress-bar" style={{ width: `${width}%`, opacity: pct == null ? 0.4 : 1 }} />
    </div>
  );
}
