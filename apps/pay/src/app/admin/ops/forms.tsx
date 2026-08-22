"use client";

import { useActionState } from "react";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";
import { runReconcileNowAction, setSettingAction, resolveQuarantineAction, replayQuarantineAction } from "@/lib/actions/ops";

const initial: AdminActionState = {};

export function RunReconcileForm() {
  const [state, action] = useActionState(runReconcileNowAction, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <AdmSubmit pendingLabel="Running...">Run now</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function SettingToggleForm({ settingKey, paused }: { settingKey: string; paused: boolean }) {
  const [state, action] = useActionState(setSettingAction, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="key" value={settingKey} />
      <input type="hidden" name="value" value={paused ? "false" : "true"} />
      <AdmSubmit variant={paused ? "primary" : "danger"} pendingLabel="...">
        {paused ? "Resume" : "Pause"}
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function QuarantineReplayForm({ id }: { id: string }) {
  const [state, action] = useActionState(replayQuarantineAction, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <AdmSubmit pendingLabel="Replaying...">Replay</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function QuarantineResolveForm({ id }: { id: string }) {
  const [state, action] = useActionState(resolveQuarantineAction, initial);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <input
        name="note"
        placeholder="what was done (e.g. booked manual adjustment)"
        autoComplete="off"
        maxLength={500}
        className="adm-input w-72 text-xs"
      />
      <AdmSubmit pendingLabel="...">Mark resolved</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}
