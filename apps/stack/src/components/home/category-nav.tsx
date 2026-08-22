import Link from "next/link";
import { PUBLICATION_CATEGORIES } from "@/lib/validation";

/** Browse-by-category entry points with live active-publication counts. */
export function CategoryNav({ counts }: { counts: Record<string, number> }) {
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return (
    <section className="space-y-4">
      <h2 className="gf-serif text-2xl font-bold">Browse by category</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <Link
          href="/?sort=newest"
          className="flex items-center justify-between gap-2 rounded-lg border border-[var(--gf-primary)] px-4 py-3 transition-colors hover:border-[var(--gf-primary)]"
        >
          <span className="font-medium text-sm">All</span>
          <span className="text-xs text-[var(--gf-faint)] tabular-nums">{total}</span>
        </Link>
        {PUBLICATION_CATEGORIES.filter((cat) => (counts[cat] ?? 0) > 0).map((cat) => (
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
