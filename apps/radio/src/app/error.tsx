"use client";

import Link from "next/link";
import { PageShell, Card } from "@/components/ui";

/** Error boundary for the station pages. The audio element lives in the layout, so a
 *  page-level error here does not stop playback. */
export default function Error({ error, reset }: { error: { message: string; digest?: string }; reset: () => void }) {
  return (
    <PageShell width="reading">
      <div className="flex flex-1 items-center justify-center py-10">
        <Card className="flex w-full max-w-md flex-col items-center gap-4 text-center">
          <h1 className="gf-display text-2xl">Something went wrong</h1>
          {error.digest && <p className="gf-num text-[11px] text-[color:var(--gf-faint)]">ref {error.digest}</p>}
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={() => reset()} className="gf-btn gf-btn-primary">
              Try again
            </button>
            <Link href="/" className="gf-btn gf-btn-ghost">
              Station
            </Link>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}
