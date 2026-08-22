"use client";

import { useActionState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  submitCampaignAction,
  setCampaignPausedAction,
  closeCampaignAction,
  deleteCampaignAction,
  pollAdFunding,
  type CampaignActionState,
} from "@/lib/actions/ads";

/**
 * A submit button that asks for confirmation before letting its form's server
 * action run. Used for destructive campaign actions (close/delete), so a stray
 * click does not end a campaign silently.
 */
export function ConfirmButton({
  children,
  confirm,
  className,
}: {
  children: React.ReactNode;
  confirm: string;
  className?: string;
}) {
  return (
    <button
      type="submit"
      onClick={(e) => {
        if (!window.confirm(confirm)) e.preventDefault();
      }}
      className={className}
    >
      {children}
    </button>
  );
}

function ActionMsg({ state }: { state: CampaignActionState }) {
  if (state.error) return <span className="text-xs text-[color:var(--gf-danger)]">{state.error}</span>;
  if (state.message) return <span className="text-xs text-[color:var(--gf-primary)]">{state.message}</span>;
  return null;
}

export function SubmitCampaignForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState<CampaignActionState, FormData>(submitCampaignAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <button className="gf-btn gf-btn-sm" disabled={pending}>
        {pending ? "Submitting" : "Submit for review"}
      </button>
      <ActionMsg state={state} />
    </form>
  );
}

export function PauseCampaignForm({ id, pause }: { id: string; pause: boolean }) {
  const [state, action, pending] = useActionState<CampaignActionState, FormData>(setCampaignPausedAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="pause" value={pause ? "1" : "0"} />
      <button className="gf-btn gf-btn-sm" disabled={pending}>
        {pending ? (pause ? "Pausing" : "Resuming") : pause ? "Pause" : "Resume"}
      </button>
      <ActionMsg state={state} />
    </form>
  );
}

export function CloseCampaignForm({ id, confirm, className = "" }: { id: string; confirm: string; className?: string }) {
  const [state, action] = useActionState<CampaignActionState, FormData>(closeCampaignAction, {});
  return (
    <form action={action} className={`flex flex-wrap items-center gap-2 ${className}`}>
      <input type="hidden" name="id" value={id} />
      <ActionMsg state={state} />
      <ConfirmButton confirm={confirm} className="gf-btn gf-btn-danger gf-btn-sm">
        Close
      </ConfirmButton>
    </form>
  );
}

export function DeleteCampaignForm({ id, name, className = "" }: { id: string; name: string; className?: string }) {
  const [state, action] = useActionState<CampaignActionState, FormData>(deleteCampaignAction, {});
  return (
    <form action={action} className={`flex flex-wrap items-center gap-2 ${className}`}>
      <input type="hidden" name="id" value={id} />
      <ActionMsg state={state} />
      <ConfirmButton confirm={`Delete the draft "${name}"? This cannot be undone.`} className="gf-btn gf-btn-danger gf-btn-sm">
        Delete
      </ConfirmButton>
    </form>
  );
}

/**
 * Silently watches the ad account while the dashboard is open (same idea as the
 * /link poller): when a deposit lands or an unmatched deposit is applied, the page
 * refreshes itself so the balance updates without a manual reload.
 */
export function DepositPoller({ balance, unmatchedCount }: { balance: string; unmatchedCount: number }) {
  const router = useRouter();
  const seen = useRef({ balance, unmatchedCount });

  useEffect(() => {
    seen.current = { balance, unmatchedCount };
  }, [balance, unmatchedCount]);

  useEffect(() => {
    const poll = setInterval(async () => {
      try {
        const s = await pollAdFunding();
        if (s && (s.balance !== seen.current.balance || s.unmatchedCount !== seen.current.unmatchedCount)) {
          router.refresh();
        }
      } catch {
        // transient network failure; next tick retries
      }
    }, 10_000);
    return () => clearInterval(poll);
  }, [router]);

  return null;
}
