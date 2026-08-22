"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { pingStatus } from "@/lib/status-store";

/**
 * Keeps a server-rendered page fresh without a manual reload. Calls
 * router.refresh() on an interval (re-running the page's server components, so
 * balances/activity update in place) and immediately when the tab regains
 * focus - handy for "I just paid in-game, tab back, and see the deposit."
 *
 * Polling pauses while the tab is hidden to avoid needless work. Only use this
 * on pages backed by cheap local-DB reads (the wallet), NOT on pages that call
 * the Treasury API on render (the admin reconcile view), or it would burn the
 * DCAPI rate limit.
 */
export function LiveRefresh({ intervalMs = 3000 }: { intervalMs?: number }) {
  const router = useRouter();

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    // Refresh the header's live status alongside the page so the wallet pill
    // never lags behind the freshly re-rendered page body.
    const refresh = () => {
      router.refresh();
      pingStatus();
    };
    const start = () => {
      if (timer == null) timer = setInterval(refresh, intervalMs);
    };
    const stop = () => {
      if (timer != null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        refresh();
        start();
      } else {
        stop();
      }
    };
    const onFocus = refresh;

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [router, intervalMs]);

  return null;
}
