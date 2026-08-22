import { PageShell } from "@/components/ui";

/** Dashboard skeleton shown while a route segment streams in. */
export default function Loading() {
  return (
    <PageShell width="office">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="gf-skeleton h-7 w-48" />
          <div className="gf-skeleton mt-2 h-4 w-64" />
        </div>
        <div className="gf-skeleton h-9 w-28" />
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="gf-card p-4">
            <div className="gf-skeleton h-3 w-20" />
            <div className="gf-skeleton mt-2 h-7 w-24" />
            <div className="gf-skeleton mt-2 h-3 w-16" />
          </div>
        ))}
      </div>

      <div className="gf-card p-5">
        <div className="gf-skeleton h-4 w-32" />
        <div className="mt-4 flex flex-col gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center justify-between gap-4">
              <div className="gf-skeleton h-4 w-2/5" />
              <div className="gf-skeleton h-4 w-16" />
            </div>
          ))}
        </div>
      </div>

      <div className="gf-card p-5">
        <div className="gf-skeleton h-4 w-40" />
        <div className="gf-skeleton mt-4 h-24 w-full" />
      </div>
    </PageShell>
  );
}
