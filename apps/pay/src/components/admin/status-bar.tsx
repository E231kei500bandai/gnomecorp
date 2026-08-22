"use client";

import { useEffect, useState } from "react";
import { clsx } from "clsx";

export interface AdminStatus {
  firmName: string; // GnomeBeacon
  firmId: number; // firm 3605
  acctId: number; // custodial account 121927 (0 when ad money is unconfigured)
  build: string; // server build id
  workerStale: boolean;
  lastPollAt: string | null;
  outflowsToAction: number; // payouts + ad withdrawals FAILED/NEEDS_RECONCILE
  moneyOpsToAction: number;
  openDeposits: number;
  openQuarantine: number;
}

export function AdminStatusBar({ status }: { status: AdminStatus }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // Defer the first set out of the synchronous effect body; then tick.
    const id = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(id);
      clearInterval(t);
    };
  }, []);

  let ago: string | null = null;
  if (status.lastPollAt && now != null) {
    const s = Math.max(0, Math.round((now - new Date(status.lastPollAt).getTime()) / 1000));
    ago = s < 90 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
  }

  const clientBuild = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
  const skew = clientBuild !== status.build;

  return (
    <header className="adm-topbar sticky top-0 z-20 flex items-center gap-3 px-4 py-2 text-xs">
      <span className="font-semibold">{status.firmName}</span>
      <span className="adm-faint adm-num">#{status.firmId}</span>
      {status.acctId > 0 && <span className="adm-faint adm-num hidden sm:inline">acct {status.acctId}</span>}
      <span className="flex items-center gap-1.5">
        <span className={clsx("inline-block h-1.5 w-1.5 rounded-full", status.workerStale ? "bg-[var(--adm-neg)]" : "bg-[var(--adm-pos)]")} />
        <span className="adm-dim">worker {status.workerStale ? "stale" : "live"}</span>
        {ago && <span className="adm-faint">· {ago}</span>}
      </span>

      <div className="flex-1" />

      {status.openQuarantine > 0 && <span className="adm-pill adm-pill-neg">{status.openQuarantine} quarantined</span>}
      {status.moneyOpsToAction > 0 && <span className="adm-pill adm-pill-warn">{status.moneyOpsToAction} money ops</span>}
      {status.outflowsToAction > 0 && <span className="adm-pill adm-pill-warn">{status.outflowsToAction} outflows</span>}
      {status.openDeposits > 0 && <span className="adm-pill adm-pill-warn">{status.openDeposits} unmatched</span>}
      <span
        className={clsx("adm-num", skew ? "adm-warn" : "adm-faint")}
        title={skew ? `deploy skew - server ${status.build} / client ${clientBuild}` : `build ${status.build}`}
      >
        {status.build.slice(0, 7)}
        {skew ? " ✗" : ""}
      </span>
    </header>
  );
}
