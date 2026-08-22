"use client";

import { useActionState } from "react";
import { refundPurchaseAction, compUnlockAction } from "@/lib/actions/admin/refunds";
import { type AdminActionState } from "@/lib/actions/admin";
import { PlayerNameInput } from "@/components/forms/player-name-input";
import { AdmSubmit, ActionMsg } from "@/components/admin/action-form";

const initial: AdminActionState = {};

/** One purchase row's refund control: optional revoke checkbox + confirmed submit. */
export function RefundPurchaseForm({ kind, id, amount, canRevoke }: { kind: string; id: string; amount: string; canRevoke: boolean }) {
  const [state, action] = useActionState(refundPurchaseAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={id} />
      {canRevoke && (
        <label className="flex items-center gap-1 text-xs adm-faint">
          <input type="checkbox" name="revoke" />
          also revoke access
        </label>
      )}
      <AdmSubmit
        variant="danger"
        pendingLabel="Refunding"
        confirm={`Refund $${amount} back to this user's wallet? The creator side is debited up to its balance; OPERATING absorbs any shortfall.`}
      >
        Refund ${amount}
      </AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}

/** Grant a free unlock of one post (no money moves). */
export function CompUnlockForm() {
  const [state, action] = useActionState(compUnlockAction, initial);
  return (
    <form action={action} className="flex items-end gap-2 flex-wrap">
      <label className="text-xs">
        <span className="adm-faint block mb-1">User</span>
        <PlayerNameInput name="user" variant="adm" search="users" placeholder="Name, id, or UUID" />
      </label>
      <label className="text-xs">
        <span className="adm-faint block mb-1">Post (URL or pub/post)</span>
        <input name="post" className="adm-input w-72" placeholder="https://gnomestack.com/p/pub/post" />
      </label>
      <AdmSubmit variant="danger" pendingLabel="Granting">Comp unlock</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}
