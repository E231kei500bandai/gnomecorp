"use client";

import { useActionState } from "react";
import { approveCampaignAction, rejectCampaignAction } from "@/lib/actions/ads-admin";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

/** Approve / reject controls for one pending campaign, with inline outcome feedback. */
export function ReviewControls({ campaignId }: { campaignId: string }) {
  const [approveState, approve] = useActionState(approveCampaignAction, initial);
  const [rejectState, reject] = useActionState(rejectCampaignAction, initial);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <form action={approve}>
          <input type="hidden" name="id" value={campaignId} />
          <AdmSubmit variant="primary" pendingLabel="Approving...">Approve</AdmSubmit>
        </form>
        <form action={reject} className="flex flex-1 items-end gap-2">
          <input type="hidden" name="id" value={campaignId} />
          <input name="note" placeholder="Reason, shown to the advertiser" className="adm-input flex-1" />
          <AdmSubmit variant="danger" pendingLabel="Rejecting...">Reject</AdmSubmit>
        </form>
      </div>
      <Msg state={approveState} />
      <Msg state={rejectState} />
    </div>
  );
}
