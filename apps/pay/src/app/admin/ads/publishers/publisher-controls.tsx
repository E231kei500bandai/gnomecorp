"use client";

import { useActionState } from "react";
import {
  rejectPublisherAction,
  suspendPublisherAction,
  editPublisherAction,
  setPublisherListedAction,
  applyPendingFirmChangeAction,
  dismissPendingFirmAction,
  approvePublisherAction,
} from "@/lib/actions/publishers";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

export function RejectPublisherForm({ publisherId }: { publisherId: string }) {
  const [state, action] = useActionState(rejectPublisherAction, initial);
  return (
    <form action={action} className="flex flex-1 flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={publisherId} />
      <input name="note" placeholder="Reason (shown to the applicant)" className="adm-input flex-1" />
      <AdmSubmit variant="danger" pendingLabel="Rejecting...">
        Reject
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function SuspendPublisherForm({ publisherId }: { publisherId: string }) {
  const [state, action] = useActionState(suspendPublisherAction, initial);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={publisherId} />
      <input name="note" required placeholder="Note to the owner (required)" className="adm-input w-72 text-xs" />
      <AdmSubmit variant="danger" pendingLabel="Suspending...">
        Suspend
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function ReactivatePublisherForm({ publisherId }: { publisherId: string }) {
  const [state, action] = useActionState(approvePublisherAction, initial);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={publisherId} />
      <AdmSubmit pendingLabel="Reactivating...">Reactivate</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

const lbl = "flex flex-col gap-1 text-[10px] uppercase tracking-wide adm-faint";

export function EditPublisherForm({
  publisherId,
  name,
  baseUrl,
  payoutDelayHours,
}: {
  publisherId: string;
  name: string;
  baseUrl: string | null;
  payoutDelayHours: number;
}) {
  const [state, action] = useActionState(editPublisherAction, initial);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={publisherId} />
      <label className={lbl}>
        Name
        <input name="name" defaultValue={name} className="adm-input w-44" />
      </label>
      <label className={lbl}>
        Site URL
        <input name="baseUrl" defaultValue={baseUrl ?? ""} className="adm-input w-56" />
      </label>
      <label className={lbl}>
        Payout hold (h)
        <input name="payoutDelayHours" type="number" min={0} max={168} defaultValue={payoutDelayHours} className="adm-input w-20" />
      </label>
      <AdmSubmit pendingLabel="Saving...">Save</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function ListedToggleForm({ publisherId, listed }: { publisherId: string; listed: boolean }) {
  const [state, action] = useActionState(setPublisherListedAction, initial);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={publisherId} />
      <input type="hidden" name="listed" value={listed ? "0" : "1"} />
      <span className="text-xs adm-dim">
        Campaign builder:{" "}
        <span className={listed ? "adm-pos" : "adm-warn"}>{listed ? "listed" : "hidden"}</span>
      </span>
      <AdmSubmit pendingLabel="...">{listed ? "Hide from new campaigns" : "List for new campaigns"}</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function FirmChangeControls({ publisherId, firm }: { publisherId: string; firm: string }) {
  const [applyState, applyAction] = useActionState(applyPendingFirmChangeAction, initial);
  const [dismissState, dismissAction] = useActionState(dismissPendingFirmAction, initial);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-[color:var(--adm-warn)] bg-[rgba(245,183,61,0.08)] px-3 py-2">
      <span className="text-xs adm-warn">
        Requested firm payout: <span className="font-medium">{firm}</span>
      </span>
      <form action={applyAction}>
        <input type="hidden" name="id" value={publisherId} />
        <AdmSubmit variant="primary" pendingLabel="Verifying...">
          Verify + apply
        </AdmSubmit>
      </form>
      <form action={dismissAction}>
        <input type="hidden" name="id" value={publisherId} />
        <AdmSubmit pendingLabel="...">Dismiss</AdmSubmit>
      </form>
      <Msg state={applyState} />
      <Msg state={dismissState} />
    </div>
  );
}
