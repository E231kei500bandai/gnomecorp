import Link from "next/link";
import type { ActivityItem } from "@/lib/campaigns";
import { formatMoney } from "@/lib/money";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function timeAgo(iso: string): string {
  const d = Date.now() - Date.parse(iso);
  if (d < HOUR) return `${Math.max(1, Math.floor(d / MIN))}m ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`;
  return `${Math.floor(d / DAY)}d ago`;
}

/** Live "who backed what" feed - social proof that the platform is moving.
 *  Anonymity is already resolved upstream (backer === "Someone"). */
export function ActivityFeed({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-bold">Recent activity</h2>
      <ul className="gf-card divide-y divide-[var(--gf-border)]">
        {items.map((it, i) => (
          <li key={`${it.at}-${i}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
            <span className="min-w-0 truncate">
              <span className="font-medium">{it.backer}</span>
              <span className="text-[var(--gf-muted)]"> backed </span>
              <Link href={`/c/${it.campaignSlug}`} className="gf-link">
                {it.campaignTitle}
              </Link>
            </span>
            <span className="flex items-center gap-3 shrink-0 tabular-nums">
              <span className="font-semibold text-[var(--gf-primary-dark)]">${formatMoney(it.amount)}</span>
              <span className="text-[var(--gf-faint)] text-xs">{timeAgo(it.at)}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
