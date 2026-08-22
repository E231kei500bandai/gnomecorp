"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Refreshes the wallet page every 10s while a recent op is still settling, so the
 * activity list moves from processing to sent without a manual reload. The server
 * only renders this while such an op exists, so polling stops on its own.
 */
export function ActivityPoller() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 10000);
    return () => clearInterval(t);
  }, [router]);
  return null;
}
