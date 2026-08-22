"use client";

import { useActionState } from "react";
import {
  changePayoutToSelfAction,
  requestFirmPayoutAction,
  cancelPendingFirmAction,
  type PayoutChangeState,
} from "@/lib/actions/publishers";

/**
 * Owner control for where a publisher's earnings pay out. Switching to the owner's
 * own linked account is applied immediately (it can only ever be their own account);
 * routing to a firm is a request an admin verifies + approves before it takes effect.
 */
export function PayoutDestinationControls({
  publisherId,
  mcName,
  pendingFirm,
}: {
  publisherId: string;
  mcName: string | null;
  pendingFirm: string | null;
}) {
  const [selfState, selfAction, selfPending] = useActionState<PayoutChangeState, FormData>(changePayoutToSelfAction, {});
  const [firmState, firmAction, firmPending] = useActionState<PayoutChangeState, FormData>(requestFirmPayoutAction, {});

  return (
    <div className="flex flex-col gap-4">
      <form action={selfAction} className="flex flex-col gap-1">
        <input type="hidden" name="id" value={publisherId} />
        <div className="flex flex-wrap items-center gap-2">
          <button disabled={selfPending} className="gf-btn gf-btn-primary gf-btn-sm">
            {selfPending ? "Updating" : "Pay to my linked account"}
          </button>
          {mcName && <span className="text-xs text-[color:var(--gf-muted)]">{mcName}</span>}
        </div>
        {selfState.error && <p className="text-xs text-[color:var(--gf-danger)]">{selfState.error}</p>}
        {selfState.ok && <p className="text-xs text-[color:var(--gf-primary)]">{selfState.ok}</p>}
      </form>

      <form action={firmAction} className="flex flex-col gap-1">
        <input type="hidden" name="id" value={publisherId} />
        <div className="text-xs text-[color:var(--gf-muted)]">Pay to a firm you own (an admin verifies it first)</div>
        <div className="flex flex-wrap items-center gap-2">
          <input name="firm" maxLength={80} placeholder="Exact firm name" className="gf-input max-w-xs" />
          <button disabled={firmPending} className="gf-btn gf-btn-sm">
            {firmPending ? "Requesting" : "Request firm payout"}
          </button>
        </div>
        {firmState.error && <p className="text-xs text-[color:var(--gf-danger)]">{firmState.error}</p>}
        {firmState.ok && <p className="text-xs text-[color:var(--gf-primary)]">{firmState.ok}</p>}
      </form>

      {pendingFirm && (
        <form action={cancelPendingFirmAction} className="gf-inset flex flex-wrap items-center gap-2 px-3 py-2">
          <input type="hidden" name="id" value={publisherId} />
          <span className="text-xs text-[color:var(--gf-warn)]">
            Requested firm payout to <span className="font-medium">{pendingFirm}</span>, pending admin review.
          </span>
          <button className="gf-btn gf-btn-ghost gf-btn-sm">
            Cancel request
          </button>
        </form>
      )}
    </div>
  );
}
