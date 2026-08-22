/** Console pending UI: table-shaped pulse rows. */
export default function Loading() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading">
      <div className="h-6 w-48 rounded bg-[var(--adm-border)]" />
      <div className="space-y-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-9 w-full rounded bg-[var(--adm-border)] opacity-60" />
        ))}
      </div>
    </div>
  );
}
