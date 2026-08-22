"use client";

import { useActionState, useState } from "react";
import { createReportAction, type ReportState } from "@/lib/actions/reports";
import { SubmitButton } from "@/components/submit-button";

const initial: ReportState = {};

/** A quiet "Report" control that expands into a reason box. Signed-in only
 *  (callers gate on the viewer); rate-limited server-side. */
export function ReportButton({ targetType, targetId, compact = false }: { targetType: "POST" | "PUBLICATION" | "COMMENT"; targetId: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState(createReportAction, initial);

  if (state.ok) {
    return <span className="text-xs text-[var(--gf-faint)]">{state.message}</span>;
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`text-[var(--gf-faint)] hover:text-[var(--gf-danger)] ${compact ? "text-xs" : "text-sm"}`}
      >
        Report
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2 w-full max-w-md">
      <input type="hidden" name="targetType" value={targetType} />
      <input type="hidden" name="targetId" value={targetId} />
      <textarea
        name="reason"
        required
        minLength={10}
        maxLength={1000}
        rows={2}
        autoFocus
        placeholder="What's wrong with this content?"
        className="gf-input text-sm!"
      />
      <div className="flex items-center gap-2">
        <SubmitButton variant="plain" className="text-xs! px-2! py-1!" pendingLabel="Sending">
          Send report
        </SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="text-xs gf-link">
          Cancel
        </button>
        {state.error && <span className="text-xs text-[var(--gf-danger)]">{state.error}</span>}
      </div>
    </form>
  );
}
