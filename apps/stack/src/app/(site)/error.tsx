"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Emoji } from "@/components/emoji";

/** Branded error boundary for the public site: own up, offer a retry and a way home. */
export default function SiteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-6">
      <div className="text-6xl" aria-hidden>
        <Emoji e="🍄" />
      </div>
      <h1 className="gf-display text-3xl sm:text-4xl">Something broke on our side</h1>
      <p className="text-[var(--gf-muted)]">
        The page hit an error. Try again, or report it on the GnomeCorp Discord if it keeps happening.
        {error.digest ? <span className="block text-xs text-[var(--gf-faint)] mt-2">Error reference: {error.digest}</span> : null}
      </p>
      <div className="flex items-center justify-center gap-3 flex-wrap">
        <button type="button" onClick={reset} className="gf-btn gf-btn-primary">
          Try again
        </button>
        <Link href="/" className="gf-btn">
          Back home
        </Link>
      </div>
    </div>
  );
}
