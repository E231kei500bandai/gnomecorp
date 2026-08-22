/** Route-level pending UI: a content-shaped pulse so navigation never feels frozen. */
export default function Loading() {
  return (
    <div className="max-w-6xl mx-auto px-4 py-10 space-y-6 animate-pulse" aria-busy="true" aria-label="Loading">
      <div className="h-8 w-64 rounded-lg bg-[var(--gf-surface-2)]" />
      <div className="h-4 w-96 max-w-full rounded bg-[var(--gf-surface-2)]" />
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="gf-card overflow-hidden">
            <div className="aspect-[16/9] bg-[var(--gf-surface-2)]" />
            <div className="p-4 space-y-2">
              <div className="h-4 w-3/4 rounded bg-[var(--gf-surface-2)]" />
              <div className="h-3 w-1/2 rounded bg-[var(--gf-surface-2)]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
