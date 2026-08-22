"use client";

import { useEffect, useState } from "react";

/**
 * Renders an instant in the viewer's local timezone. The server cannot know the
 * viewer's zone, so it renders `fallback` (default: nothing) and the client swaps
 * in the local text after mount; SSR and first client render match exactly.
 */
export function LocalTime({ iso, fallback = "" }: { iso: string; fallback?: string }) {
  const [text, setText] = useState(fallback);
  useEffect(() => {
    setText(
      new Date(iso).toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  }, [iso]);
  return <span>{text}</span>;
}
