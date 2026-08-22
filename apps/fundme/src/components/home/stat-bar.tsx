import type { PlatformStats } from "@/lib/stats";
import { formatMoney } from "@/lib/money";

/** The momentum bar: total raised / live campaigns / backers. */
export function StatBar({ stats }: { stats: PlatformStats }) {
  const items = [
    { value: `$${formatMoney(stats.raised)}`, label: "raised on GnomeFundMe" },
    { value: stats.campaigns.toLocaleString(), label: stats.campaigns === 1 ? "live campaign" : "live campaigns" },
    { value: stats.backers.toLocaleString(), label: stats.backers === 1 ? "backer" : "backers" },
  ];
  return (
    <div className="grid grid-cols-3 gap-3">
      {items.map((it) => (
        <div key={it.label} className="gf-inset px-4 py-3 text-center">
          <div className="text-xl sm:text-2xl font-extrabold tabular-nums text-[var(--gf-primary-dark)]">{it.value}</div>
          <div className="text-xs text-[var(--gf-muted)] mt-0.5">{it.label}</div>
        </div>
      ))}
    </div>
  );
}
