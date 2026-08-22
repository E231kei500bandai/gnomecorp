"use client";

import { useActionState, useState } from "react";
import { setPaymentsStatusAction, type AdminActionState } from "@/lib/actions/admin";
import { DEFAULT_PAYMENTS_MESSAGE } from "@/lib/site-status";
import { AdmSubmit, ActionMsg } from "@/components/admin/action-form";
import { Emoji } from "@/components/emoji";

const initial: AdminActionState = {};

export function PaymentsControlForm({
  initialPaused,
  initialMessage,
}: {
  initialPaused: boolean;
  initialMessage: string;
}) {
  const [state, action] = useActionState(setPaymentsStatusAction, initial);
  const [paused, setPaused] = useState(initialPaused);
  const [message, setMessage] = useState(initialMessage);

  return (
    <form action={action} className="space-y-4">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          name="paymentsPaused"
          checked={paused}
          onChange={(e) => setPaused(e.target.checked)}
          className="h-4 w-4 accent-[var(--adm-warn)]"
        />
        <span className="text-sm font-semibold">Pause payments (block deposits + withdrawals/payouts)</span>
      </label>
      <p className="adm-faint text-xs leading-relaxed">
        Blocks every Treasury cash-in/out (wallet deposits, wallet withdrawals, publication payouts, firm payouts, and
        admin firm withdrawals) and shows the banner below site-wide. Reading, posting, comments, and internal
        purchases (subscriptions, passes, unlocks) keep working; the worker keeps crediting any deposit that still
        arrives. Independent of the full shutdown switch.
      </p>

      <label className="flex flex-col gap-1">
        <span className="adm-faint text-[0.58rem] uppercase">Banner message</span>
        <textarea
          name="paymentsMessage"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={2000}
          rows={3}
          className="adm-input"
          placeholder={DEFAULT_PAYMENTS_MESSAGE}
        />
      </label>

      <div className="space-y-1">
        <span className="adm-faint text-[0.58rem] uppercase">Banner preview</span>
        <div
          className="rounded px-3 py-2 text-center text-xs"
          style={{ backgroundColor: "#fef3c7", color: "#7c2d12", border: "1px solid #f59e0b" }}
        >
          <span className="font-semibold"><Emoji e="⏸" label="Paused" /> Payments paused.</span> {message.trim() || DEFAULT_PAYMENTS_MESSAGE}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <AdmSubmit variant="primary" pendingLabel="Saving">Save payments status</AdmSubmit>
        <ActionMsg state={state} />
      </div>
    </form>
  );
}
