"use client";

import { useActionState } from "react";
import { resolveReportAction, type ReportState } from "@/lib/actions/reports";
import { AdmSubmit, ActionMsg } from "@/components/admin/action-form";

const initial: ReportState = {};

/** Close one report: optional note + Resolve / Dismiss. */
export function ResolveReportForm({ reportId }: { reportId: string }) {
  const [state, action] = useActionState(resolveReportAction, initial);
  if (state.ok) return <span className="adm-pos text-xs">{state.message}</span>;
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <input type="hidden" name="reportId" value={reportId} />
      <input name="resolution" placeholder="Note (optional)" className="adm-input w-44" autoComplete="off" />
      <AdmSubmit name="outcome" value="RESOLVED" pendingLabel="Working">Resolve</AdmSubmit>
      <AdmSubmit name="outcome" value="DISMISSED" pendingLabel="Working">Dismiss</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}
