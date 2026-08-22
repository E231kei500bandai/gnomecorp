import Link from "next/link";
import { clsx } from "clsx";
import { formatAdminDate } from "@/lib/admin-format";
import { Pill } from "@/components/admin/ui";
import { WhisperPalette } from "@/components/admin/whisper-palette";

// Companies was dropped: it ran the same overview call as Overview and added three
// columns, two of which were the projection.
const TABS = [
  { href: "/admin/whisper", key: "overview", label: "Overview" },
  { href: "/admin/whisper/findings", key: "findings", label: "Findings" },
  { href: "/admin/whisper/week", key: "week", label: "Cash" },
  { href: "/admin/whisper/trade", key: "trade", label: "Trade" },
  { href: "/admin/whisper/board", key: "board", label: "Board" },
  { href: "/admin/whisper/txns", key: "txns", label: "Ledger" },
  { href: "/admin/whisper/explore", key: "explore", label: "Explore" },
  { href: "/admin/whisper/counterparties", key: "counterparties", label: "Counterparties" },
  { href: "/admin/whisper/identity", key: "identity", label: "Identity" },
  { href: "/admin/whisper/recurring", key: "recurring", label: "Recurring" },
  { href: "/admin/whisper/ads", key: "ads", label: "Ads" },
  { href: "/admin/whisper/coverage", key: "coverage", label: "Coverage" },
  { href: "/admin/whisper/rules", key: "rules", label: "Rules" },
] as const;

export type WhisperTab = (typeof TABS)[number]["key"];

export function WhisperTabs({ active, period }: { active: WhisperTab; period?: string }) {
  const suffix = period ? `?period=${encodeURIComponent(period)}` : "";
  return (
    <div className="flex flex-wrap items-center gap-1">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={`${t.href}${suffix}`}
          className={clsx("adm-btn", active === t.key && "pointer-events-none font-semibold text-[color:var(--adm-text)]")}
        >
          {t.label}
        </Link>
      ))}
      {/* Every binding the palette offers is also one of the links beside it. The
          keyboard is a shortcut for someone who knows where they are going, never the
          only route to anywhere. */}
      <WhisperPalette />
    </div>
  );
}

/**
 * Explicit reporting periods, built from the months the corpus actually covers.
 * The old picker offered 30/90/180 rolling days against 57 days of history, so
 * all three buttons returned the same rows, and none of them named a period a
 * figure could be attributed to.
 */
export function PeriodPicker({
  basePath,
  active,
  months,
}: {
  basePath: string;
  active: string;
  months: string[];
}) {
  // Rolling and to-date selectors first, because they are what a daily reader wants,
  // then the calendar months the corpus covers, then everything. The custom range
  // lives in the date inputs below rather than as a button.
  const quick = [
    { key: "last7", label: "7d" },
    { key: "last30", label: "30d" },
    { key: "mtd", label: "MTD" },
    { key: "qtd", label: "QTD" },
    { key: "ytd", label: "YTD" },
  ];
  const calendar = months.slice(0, 4).map((m) => ({ key: m, label: monthLabel(m) }));
  const years = [...new Set(months.map((m) => m.slice(0, 4)))].map((y) => ({ key: y, label: y }));

  const link = (key: string, label: string) => (
    <Link
      key={key}
      href={`${basePath}?period=${encodeURIComponent(key)}`}
      className={clsx("adm-btn", active === key && "pointer-events-none font-semibold text-[color:var(--adm-text)]")}
    >
      {label}
    </Link>
  );

  return (
    <div className="flex flex-wrap items-center gap-1">
      {quick.map((o) => link(o.key, o.label))}
      <span className="mx-1 h-4 w-px bg-[color:var(--adm-border-2)]" />
      {calendar.map((o) => link(o.key, o.label))}
      {years.map((o) => link(o.key, o.label))}
      {link("all", "All")}
      <form method="get" action={basePath} className="ml-1 flex items-center gap-1">
        <input type="date" name="from" className="adm-input" aria-label="From" />
        <input type="date" name="to" className="adm-input" aria-label="To" />
        <button type="submit" className="adm-btn">
          Range
        </button>
      </form>
    </div>
  );
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${SHORT[m - 1]} ${String(y).slice(2)}`;
}

/** How old the data behind this page is. Shown on every whisper surface, because a
 *  stalled sync previously rendered as ordinary numbers with nothing marking them. */
export function Freshness({
  enabled,
  freshAt,
  stale,
}: {
  enabled: boolean;
  freshAt: Date | null;
  stale: boolean;
}) {
  if (!enabled) return <Pill tone="warn">syncs off</Pill>;
  if (freshAt === null) return <Pill tone="neg">never synced</Pill>;
  return (
    <Pill tone={stale ? "neg" : undefined}>
      {stale ? "stale as of " : "synced "}
      {formatAdminDate(freshAt, "minute")}
    </Pill>
  );
}
