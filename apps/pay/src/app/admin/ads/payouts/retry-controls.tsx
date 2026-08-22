"use client";

import { useActionState } from "react";
import { retryPayoutsNow, retryWithdrawalsNow } from "@/lib/actions/payouts-admin";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

export function RetryPayoutsForm() {
  const [state, action] = useActionState(retryPayoutsNow, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <AdmSubmit pendingLabel="Dispatching...">Retry now</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function RetryWithdrawalsForm() {
  const [state, action] = useActionState(retryWithdrawalsNow, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <AdmSubmit pendingLabel="Dispatching...">Retry now</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}
