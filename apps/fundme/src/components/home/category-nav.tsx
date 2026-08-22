import Link from "next/link";
import { CAMPAIGN_CATEGORIES } from "@/lib/validation";

/** Browse-by-category entry points with live active-campaign counts. */
export function CategoryNav({ counts }: { counts: Record<string, number> }) {
  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-bold">Browse by category</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {CAMPAIGN_CATEGORIES.map((cat) => (
          <Link
            key={cat}
            href={`/?category=${encodeURIComponent(cat)}`}
            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--gf-border)] px-4 py-3 transition-colors hover:border-[var(--gf-primary)]"
          >
            <span className="font-medium text-sm">{cat}</span>
            <span className="text-xs text-[var(--gf-faint)] tabular-nums">{counts[cat] ?? 0}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
