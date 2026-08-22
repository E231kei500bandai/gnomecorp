"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Shows a mm:ss countdown to `expiresAt` and refreshes the server component
 * every few seconds so a resolved link / arrived deposit appears automatically.
 */
export function Countdown({ expiresAt, pollMs = 5000 }: { expiresAt: string; pollMs?: number }) {
  const router = useRouter();
  const [remaining, setRemaining] = useState(() => Math.max(0, new Date(expiresAt).getTime() - Date.now()));

  useEffect(() => {
    const tick = setInterval(() => {
      setRemaining(Math.max(0, new Date(expiresAt).getTime() - Date.now()));
    }, 1000);
    return () => clearInterval(tick);
  }, [expiresAt]);

  useEffect(() => {
    const poll = setInterval(() => router.refresh(), pollMs);
    return () => clearInterval(poll);
  }, [router, pollMs]);

  const m = Math.floor(remaining / 60000);
  const s = Math.floor((remaining % 60000) / 1000);
  return (
    // accent-ink, not gold: time-critical text has to pass contrast on the cream bg.
    <span className="font-extrabold font-semibold text-[var(--gf-accent-ink)] tabular-nums">
      {m}:{String(s).padStart(2, "0")}
    </span>
  );
}
