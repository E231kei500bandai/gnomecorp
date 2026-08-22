"use client";

import { useActionState } from "react";
import { freezeAdAccountAction, unfreezeAdAccountAction } from "@/lib/actions/ads-admin";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

/** Freeze (reason required, audited) or unfreeze an advertiser account. */
export function FreezeControls({ accountId, frozen }: { accountId: string; frozen: boolean }) {
  const [freezeState, freeze] = useActionState(freezeAdAccountAction, initial);
  const [unfreezeState, unfreeze] = useActionState(unfreezeAdAccountAction, initial);
  return (
    <div className="flex flex-col gap-1">
      {frozen ? (
        <form action={unfreeze} className="flex items-center gap-2">
          <input type="hidden" name="id" value={accountId} />
          <AdmSubmit pendingLabel="Unfreezing...">Unfreeze</AdmSubmit>
        </form>
      ) : (
        <form action={freeze} className="flex items-center gap-1">
          <input type="hidden" name="id" value={accountId} />
          <input name="reason" placeholder="Reason" className="adm-input w-36 text-xs" />
          <AdmSubmit variant="danger" pendingLabel="Freezing...">Freeze</AdmSubmit>
        </form>
      )}
      <Msg state={freezeState} />
      <Msg state={unfreezeState} />
    </div>
  );
}
