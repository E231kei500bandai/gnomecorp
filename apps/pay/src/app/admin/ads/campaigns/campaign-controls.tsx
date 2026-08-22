"use client";

import Link from "next/link";
import { useActionState } from "react";
import { holdCampaignAction, releaseCampaignAction } from "@/lib/actions/ads-admin";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

/**
 * Per-row roster controls: admin hold (with an advertiser-visible reason) for live
 * campaigns, release for held ones, and a shortcut to the account page (freeze lives
 * there, next to the account's money state).
 */
export function CampaignRowControls({
  campaignId,
  accountId,
  status,
  adminHold,
}: {
  campaignId: string;
  accountId: string;
  status: string;
  adminHold: boolean;
}) {
  const [holdState, hold] = useActionState(holdCampaignAction, initial);
  const [releaseState, release] = useActionState(releaseCampaignAction, initial);
  const holdable = !adminHold && (status === "ACTIVE" || status === "PAUSED");
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {holdable && (
          <form action={hold} className="flex items-center gap-1">
            <input type="hidden" name="id" value={campaignId} />
            <input name="reason" placeholder="Reason, shown to the advertiser" className="adm-input w-44 text-xs" />
            <AdmSubmit variant="danger" pendingLabel="Holding...">Hold</AdmSubmit>
          </form>
        )}
        {adminHold && (
          <form action={release}>
            <input type="hidden" name="id" value={campaignId} />
            <AdmSubmit pendingLabel="Releasing...">Release</AdmSubmit>
          </form>
        )}
        <Link href={`/admin/ads/accounts/${accountId}`} className="adm-link text-xs whitespace-nowrap">
          Freeze account
        </Link>
      </div>
      <Msg state={holdState} />
      <Msg state={releaseState} />
    </div>
  );
}
