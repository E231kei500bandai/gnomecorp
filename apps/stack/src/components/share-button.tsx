"use client";

import { useState } from "react";

/** Share a post/publication: native share sheet where available (mobile), else copy the link. */
export function ShareButton({ url, title, className = "" }: { url: string; title?: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function onShare() {
    const fullUrl = url.startsWith("http") ? url : `https://gnomestack.com${url}`;
    const nav = typeof navigator !== "undefined" ? navigator : undefined;
    if (nav?.share) {
      try {
        await nav.share({ title, url: fullUrl });
      } catch {
        // user dismissed the share sheet - nothing to do
      }
      return;
    }
    try {
      await nav?.clipboard?.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable - silently ignore
    }
  }

  return (
    <button type="button" onClick={onShare} className={`gf-btn gf-btn-ghost text-sm ${className}`} title="Share or copy link">
      {copied ? "✓ Link copied" : "↗ Share"}
    </button>
  );
}
