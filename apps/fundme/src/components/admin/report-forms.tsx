"use client";

import { useActionState } from "react";
import { resolveReportAction, type ReportState } from "@/lib/actions/reports";

const initial: ReportState = {};

/** Resolve / dismiss a single report, with an optional note. */
export function ResolveReportForm({ reportId }: { reportId: string }) {
  const [state, action] = useActionState(resolveReportAction, initial);
  return (
    <form action={action} className="flex flex-col gap-1.5">
      <input type="hidden" name="reportId" value={reportId} />
      <input name="resolution" maxLength={1000} placeholder="Note (optional)" className="adm-input text-xs" autoComplete="off" />
      <div className="flex items-center gap-1.5">
        <button type="submit" name="outcome" value="RESOLVED" className="adm-btn adm-btn-primary">
          Resolve
        </button>
        <button type="submit" name="outcome" value="DISMISSED" className="adm-btn">
          Dismiss
        </button>
      </div>
      {state.error && <span className="adm-neg text-xs">{state.error}</span>}
      {state.ok && state.message && <span className="adm-pos text-xs">{state.message}</span>}
    </form>
  );
}
