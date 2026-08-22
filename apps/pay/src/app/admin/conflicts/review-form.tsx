"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { reviewConflictAction } from "@/lib/actions/conflicts";
import { Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

function StatusButton({ value, label, danger }: { value: string; label: string; danger?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      name="status"
      value={value}
      disabled={pending}
      className={danger ? "adm-btn adm-btn-danger" : "adm-btn"}
    >
      {label}
    </button>
  );
}

export function ConflictReviewForm({ conflictId, note }: { conflictId: string; note: string | null }) {
  const [state, action] = useActionState(reviewConflictAction, initial);
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <input type="hidden" name="id" value={conflictId} />
      <label className="flex-1 text-xs adm-dim">
        Note
        <input
          name="note"
          defaultValue={note ?? ""}
          placeholder="e.g. confirmed alts, reported to staff"
          className="adm-input mt-1 w-full"
        />
      </label>
      <div className="flex items-center gap-2">
        <StatusButton value="FLAGGED" label="Flag violation" danger />
        <StatusButton value="RESOLVED" label="Resolve" />
        <StatusButton value="IGNORED" label="Dismiss" />
        <Msg state={state} />
      </div>
    </form>
  );
}
