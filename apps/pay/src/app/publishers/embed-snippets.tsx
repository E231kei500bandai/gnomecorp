"use client";

import { useState } from "react";

/** A copyable code block for one ad-unit embed snippet. */
function Snippet({ label, size, code }: { label: string; size: string; code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable; the code is selectable in the box */
    }
  }
  return (
    <div className="gf-inset p-3">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-xs font-medium">
          {label} <span className="text-[color:var(--gf-muted)]">({size})</span>
        </span>
        <button type="button" onClick={copy} className="gf-btn gf-btn-ghost gf-btn-sm">
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all text-[11px] leading-relaxed text-[color:var(--gf-muted)]">
        {code}
      </pre>
    </div>
  );
}

export function EmbedSnippets({ items }: { items: { label: string; size: string; code: string }[] }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {items.map((it) => (
        <Snippet key={it.label} {...it} />
      ))}
    </div>
  );
}
