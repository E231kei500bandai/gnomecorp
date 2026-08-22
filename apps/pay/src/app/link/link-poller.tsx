"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { pollLinkStatus, type LinkPollState } from "@/lib/actions/link";

/**
 * Watches a link challenge: polls the link status every few seconds, refreshes the
 * page when the account links, shows a live countdown to the code's expiry
 * (refreshing once when it lapses so the page offers a new code), and surfaces the
 * two parked-payment failure modes (wrong amount, identity conflict).
 */
export function LinkPoller({ expiresAt, initialState = "waiting" }: { expiresAt: string; initialState?: LinkPollState }) {
  const router = useRouter();
  const [left, setLeft] = useState<number | null>(null);
  const [state, setState] = useState<LinkPollState>(initialState);
  const lapsed = useRef(false);

  useEffect(() => {
    const tick = () => {
      const l = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
      setLeft(l);
      if (l <= 0 && !lapsed.current) {
        lapsed.current = true;
        router.refresh();
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [expiresAt, router]);

  useEffect(() => {
    const poll = setInterval(async () => {
      const s = await pollLinkStatus();
      if (s.state === "linked") {
        router.refresh();
        return;
      }
      setState(s.state);
    }, 5000);
    return () => clearInterval(poll);
  }, [router]);

  const countdown =
    left === null
      ? null
      : left <= 0
        ? "This code expired. Start a new one."
        : `This code expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}.`;

  if (state === "conflict") {
    return (
      <p className="text-xs text-[color:var(--gf-danger)]">
        We received your payment, but that Minecraft account could not be linked because it conflicts with an existing
        link. The payment is parked for an operator to review.
      </p>
    );
  }
  if (state === "stray") {
    return (
      <div className="flex flex-col gap-1 text-xs">
        <p className="text-[color:var(--gf-danger)]">
          A payment arrived that matched no code. If that was you, it is parked and an operator can apply it. You can
          start a new code.
        </p>
        {countdown && <p className="text-[color:var(--gf-muted)]">{countdown}</p>}
      </div>
    );
  }
  return (
    <p className="text-xs text-[color:var(--gf-muted)]">
      {countdown === null ? "Waiting for your payment." : left !== null && left > 0 ? `Waiting for your payment. ${countdown}` : countdown}
    </p>
  );
}
