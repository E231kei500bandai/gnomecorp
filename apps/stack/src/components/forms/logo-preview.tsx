"use client";

import { useState } from "react";
import { Emoji } from "@/components/emoji";

/**
 * Live square preview of a masthead logo URL, rendered the way the site shows it
 * (small, rounded, object-cover). Shown under the logo input in the publication
 * forms once a URL is entered, so a creator can confirm the image before saving.
 * A logo is always displayed square, so it needs a preview but not the drag-to-
 * frame editor the wide cover image uses.
 */
export function LogoPreview({ url }: { url: string }) {
  const [error, setError] = useState(false);
  // Reset the error flag when the URL changes (render-time derived state).
  const [tracked, setTracked] = useState(url);
  if (url !== tracked) {
    setTracked(url);
    setError(false);
  }

  return (
    <div className="mt-2 flex items-center gap-3">
      <div className="w-12 h-12 rounded-lg overflow-hidden border border-[var(--gf-border)] bg-[var(--gf-surface-2)] flex items-center justify-center shrink-0">
        {error ? (
          <span className="text-[var(--gf-faint)] text-lg" aria-hidden>
            <Emoji e="🍄" />
          </span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="Logo preview" onError={() => setError(true)} className="w-full h-full object-cover" />
        )}
      </div>
      <span className="text-xs text-[var(--gf-faint)]">
        {error ? "That image could not be loaded. Check the URL is a direct image link." : "Masthead preview"}
      </span>
    </div>
  );
}
