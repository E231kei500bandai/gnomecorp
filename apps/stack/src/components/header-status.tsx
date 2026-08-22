"use client";

import { useSyncExternalStore } from "react";
import { formatMoney } from "@/lib/money";
import { subscribeStatus, getStatus, getServerStatus, pingStatus } from "@/lib/status-store";

/** The header wallet amount, kept live by the status store (deposits landing
 *  in-game show up without a navigation). Falls back to the server-rendered
 *  value until the first fetch. */
export function LiveBalance({ initial }: { initial: string }) {
  const s = useSyncExternalStore(subscribeStatus, getStatus, getServerStatus);
  return <span className="tabular-nums text-[var(--gf-primary-dark)]">${formatMoney(s.balance ?? initial)}</span>;
}

/** The header bell badge, kept live by the status store (clears after reading
 *  notifications without a refresh; new arrivals appear while browsing). */
export function LiveUnreadBadge({ initial }: { initial: number }) {
  const s = useSyncExternalStore(subscribeStatus, getStatus, getServerStatus);
  const unread = s.unread ?? initial;
  if (unread <= 0) return null;
  return (
    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--gf-unread)] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
      {unread > 9 ? "9+" : unread}
    </span>
  );
}

/** Fire-and-forget status refresh on mount: dropped onto pages whose server
 *  render just changed the numbers (notifications mark-read, wallet). */
export function StatusPing() {
  // useSyncExternalStore's subscribe runs only on the client, post-hydration -
  // a safe place for a one-shot ping without setState-in-effect lint noise.
  useSyncExternalStore(
    (cb) => {
      pingStatus();
      return subscribeStatus(cb);
    },
    getStatus,
    getServerStatus,
  );
  return null;
}
