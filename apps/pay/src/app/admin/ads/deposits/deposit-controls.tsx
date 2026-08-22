"use client";

import { useActionState } from "react";
import { applyDepositToIdentity, dismissDeposit } from "@/lib/actions/deposits-admin";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

export function DepositResolveControls({
  depositId,
  amount,
  suggestion,
}: {
  depositId: string;
  amount: string;
  suggestion: { identityId: string; mcName: string | null; discordId: string } | null;
}) {
  const [applyState, applyAction] = useActionState(applyDepositToIdentity, initial);
  const [dismissState, dismissAction] = useActionState(dismissDeposit, initial);

  return (
    <div className="flex flex-col gap-2">
      {suggestion && (
        <form action={applyAction} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="depositId" value={depositId} />
          <input type="hidden" name="identity" value={suggestion.identityId} />
          <span className="text-xs adm-pos">
            Now linked: {suggestion.mcName ?? suggestion.identityId}{" "}
            <span className="adm-dim">(discord {suggestion.discordId})</span>
          </span>
          <AdmSubmit variant="primary" pendingLabel="Applying...">
            Apply to this account
          </AdmSubmit>
        </form>
      )}
      <form action={applyAction} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="depositId" value={depositId} />
        <input name="identity" placeholder="identity id / MC name / Discord id" className="adm-input w-64 text-xs" />
        <AdmSubmit pendingLabel="Applying...">{`Apply $${amount}`}</AdmSubmit>
        <Msg state={applyState} />
      </form>
      <form action={dismissAction} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="depositId" value={depositId} />
        <input name="note" required placeholder="Note (required)" className="adm-input w-64 text-xs" />
        <AdmSubmit variant="danger" pendingLabel="Dismissing...">
          Dismiss
        </AdmSubmit>
        <Msg state={dismissState} />
      </form>
    </div>
  );
}
