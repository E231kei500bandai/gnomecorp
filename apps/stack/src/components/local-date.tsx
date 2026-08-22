"use client";

import { useSyncExternalStore } from "react";

/**
 * A timestamp rendered in the VIEWER's timezone and locale. Server components
 * formatting dates with bare toLocaleDateString() bake in the server's zone
 * (UTC on Railway), so every reader saw server-time dates. This renders a
 * deterministic UTC string on the server, then swaps to the viewer's local
 * formatting at hydration (useSyncExternalStore re-renders when the client
 * snapshot differs from the server one).
 */

const subscribe = () => () => {};

type DateFormat = "date" | "longDate" | "monthYear" | "datetime";

function fmt(iso: string, format: DateFormat, utc: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const tz = utc ? ({ timeZone: "UTC" } as const) : {};
  switch (format) {
    case "longDate":
      return d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric", ...tz });
    case "monthYear":
      return d.toLocaleDateString(undefined, { month: "short", year: "numeric", ...tz });
    case "datetime":
      return d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short", ...tz });
    default:
      return d.toLocaleDateString(undefined, { ...tz });
  }
}

export function LocalDate({ iso, format = "date", className }: { iso: string; format?: DateFormat; className?: string }) {
  const text = useSyncExternalStore(
    subscribe,
    () => fmt(iso, format, false),
    () => fmt(iso, format, true),
  );
  return (
    <time dateTime={iso} className={className} suppressHydrationWarning>
      {text}
    </time>
  );
}
