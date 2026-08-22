"use client";

import { useActionState } from "react";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";
import { redriveMoneyOpAction, acknowledgeMoneyOpAction, runReconcilePassAction } from "@/lib/actions/money-admin";

const initial: AdminActionState = {};

export function RedriveForm({ opId }: { opId: string }) {
  const [state, action] = useActionState(redriveMoneyOpAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="opId" value={opId} />
      <AdmSubmit pendingLabel="...">Re-drive</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function AcknowledgeForm({ opId }: { opId: string }) {
  const [state, action] = useActionState(acknowledgeMoneyOpAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="opId" value={opId} />
      <AdmSubmit pendingLabel="...">Acknowledge</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function ReconcilePassForm() {
  const [state, action] = useActionState(runReconcilePassAction, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <AdmSubmit pendingLabel="Running...">Run reconcile pass now</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}
