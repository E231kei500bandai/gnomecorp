"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { clsx } from "clsx";
import {
  sweepUnattributedAction,
  retryWithdrawalsAction,
  campaignAdminAction,
  refundContributionAction,
  attributeUnattributedAction,
  seedGovReliefAction,
  suspendUserAction,
  returnFundsAction,
  escheatEscrowAction,
  escheatWalletAction,
  type AdminActionState,
} from "@/lib/actions/admin";
import { PlayerNameInput } from "@/components/forms/player-name-input";

const initial: AdminActionState = {};

function AdmSubmit({
  children,
  pendingLabel,
  variant = "default",
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  variant?: "default" | "primary" | "danger";
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className={clsx("adm-btn", variant === "primary" && "adm-btn-primary", variant === "danger" && "adm-btn-danger")}
    >
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}

function Msg({ state }: { state: AdminActionState }) {
  if (state.message) return <span className="adm-pos text-xs">{state.message}</span>;
  if (state.error) return <span className="adm-neg text-xs">{state.error}</span>;
  return null;
}

export function SweepUnattributedForm() {
  const [state, action] = useActionState(sweepUnattributedAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <AdmSubmit pendingLabel="Sweeping...">Sweep unattributed → operating</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function RetryWithdrawalsForm() {
  const [state, action] = useActionState(retryWithdrawalsAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <AdmSubmit pendingLabel="Retrying...">Retry stuck outflows</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function SeedGovReliefForm() {
  const [state, action] = useActionState(seedGovReliefAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <AdmSubmit pendingLabel="Seeding...">Seed Government Relief campaigns</AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function AttributeUnattributedForm({
  postingId,
  amount,
  suggestion,
}: {
  postingId: string;
  amount: string;
  suggestion: { userId: string; label: string; basis: string } | null;
}) {
  const [state, action] = useActionState(attributeUnattributedAction, initial);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="postingId" value={postingId} />
      {suggestion ? (
        <span className="adm-faint text-[0.7rem]">
          → <span className="adm-pos">{suggestion.label}</span> <span className="adm-dim">({suggestion.basis})</span>
        </span>
      ) : (
        <span className="adm-faint text-[0.7rem]">no automatic match, paste a user id</span>
      )}
      <div className="flex items-center gap-2">
        <PlayerNameInput
          name="userId"
          search="users"
          defaultValue={suggestion?.userId ?? ""}
          defaultLabel={suggestion?.label}
          variant="adm"
          className="adm-input w-44 text-xs"
          placeholder="name / uuid / discord / id"
        />
        <AdmSubmit pendingLabel="...">Credit ${amount}</AdmSubmit>
      </div>
      <Msg state={state} />
    </form>
  );
}

export function CampaignActionForm({
  campaignId,
  action: act,
  label,
  variant,
}: {
  campaignId: string;
  action: string;
  label: string;
  variant?: "default" | "primary" | "danger";
}) {
  const [state, action] = useActionState(campaignAdminAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="campaignId" value={campaignId} />
      <input type="hidden" name="action" value={act} />
      {act === "SUSPEND" && (
        <input
          name="reason"
          placeholder="reason (shown to owner)"
          autoComplete="off"
          maxLength={500}
          className="adm-input w-56 text-xs"
        />
      )}
      <AdmSubmit variant={variant} pendingLabel="...">
        {label}
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

export function RefundContributionForm() {
  const [state, action] = useActionState(refundContributionAction, initial);
  return (
    <form action={action} className="flex items-end gap-2 flex-wrap">
      <label className="flex flex-col gap-1">
        <span className="adm-kpi-label">Refund contribution (by id)</span>
        <input name="contributionId" placeholder="contribution id" autoComplete="off" className="adm-input w-64" />
      </label>
      <AdmSubmit variant="danger" pendingLabel="Refunding...">
        Refund
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

/** Suspend / reinstate a user from the player report. Suspending also takes down
 *  their live campaigns and drops them from the leaderboard (see suspendUserAction). */
export function SuspendUserForm({
  userId,
  suspended,
  suspendedReason,
}: {
  userId: string;
  suspended: boolean;
  suspendedReason?: string | null;
}) {
  const [state, action] = useActionState(suspendUserAction, initial);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="action" value={suspended ? "UNSUSPEND" : "SUSPEND"} />
      {suspended ? (
        <span className="adm-faint text-xs">
          Suspended{suspendedReason ? `: ${suspendedReason}` : ""}.
        </span>
      ) : (
        <label className="flex flex-col gap-1">
          <span className="adm-kpi-label">Reason (optional)</span>
          <input name="reason" placeholder="why this account is being suspended" autoComplete="off" className="adm-input w-72" />
        </label>
      )}
      <AdmSubmit variant={suspended ? "default" : "danger"} pendingLabel="...">
        {suspended ? "Reinstate user" : "Suspend user"}
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

/** Return a suspended user's wallet balance to their linked Minecraft account. */
export function ReturnWalletForm({ userId, balance, linked }: { userId: string; balance: string; linked: boolean }) {
  const [state, action] = useActionState(returnFundsAction, initial);
  const hasFunds = Number(balance) > 0;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="kind" value="wallet" />
      <input type="hidden" name="userId" value={userId} />
      <span className="adm-faint text-xs">
        Wallet balance <span className="adm-num">${balance}</span>
      </span>
      {!hasFunds ? (
        <span className="adm-faint text-[0.7rem]">nothing to return</span>
      ) : !linked ? (
        <span className="adm-warn text-[0.7rem]">no linked Minecraft account to receive funds</span>
      ) : (
        <AdmSubmit variant="danger" pendingLabel="Returning...">
          Return ${balance} to their MC account
        </AdmSubmit>
      )}
      <Msg state={state} />
    </form>
  );
}

/** Return a suspended owner's campaign escrow: pay it to the owner, or refund the donors. */
export function ReturnEscrowButtons({ campaignId, escrow }: { campaignId: string; escrow: string }) {
  const [state, action] = useActionState(returnFundsAction, initial);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <form action={action} className="inline-flex">
          <input type="hidden" name="kind" value="escrow_owner" />
          <input type="hidden" name="campaignId" value={campaignId} />
          <AdmSubmit pendingLabel="...">Pay ${escrow} → owner</AdmSubmit>
        </form>
        <form action={action} className="inline-flex">
          <input type="hidden" name="kind" value="escrow_refund" />
          <input type="hidden" name="campaignId" value={campaignId} />
          <AdmSubmit variant="danger" pendingLabel="...">Refund donors</AdmSubmit>
        </form>
      </div>
      <Msg state={state} />
    </div>
  );
}

/** Owner-only: escheat a deported owner's stranded campaign escrow into the owner's
 *  own GnomeFundMe wallet. Internal reclassification (no Treasury send); a legal
 *  basis is required and recorded. An empty amount claims the full escrow. */
export function EscheatEscrowForm({ campaignId, escrow }: { campaignId: string; escrow: string }) {
  const [state, action] = useActionState(escheatEscrowAction, initial);
  const hasFunds = Number(escrow) > 0;
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="campaignId" value={campaignId} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="adm-kpi-label">Amount</span>
          <input
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder={hasFunds ? escrow : "0.00"}
            className="adm-input w-24 text-xs"
          />
        </label>
        <label className="flex flex-col gap-1 flex-1 min-w-[18rem]">
          <span className="adm-kpi-label">Legal basis (required)</span>
          <input
            name="legalBasis"
            autoComplete="off"
            maxLength={1000}
            placeholder="owner permanently deported; escrow abandoned"
            className="adm-input w-full text-xs"
          />
        </label>
        {hasFunds ? (
          <AdmSubmit variant="danger" pendingLabel="Escheating...">
            Escheat to my wallet
          </AdmSubmit>
        ) : (
          <span className="adm-faint text-[0.7rem]">no escrow to claim</span>
        )}
      </div>
      <Msg state={state} />
    </form>
  );
}

/** Owner-only: escheat a deported user's stranded wallet balance into the owner's
 *  own GnomeFundMe wallet. Internal reclassification (no Treasury send); a legal
 *  basis is required and recorded. An empty amount claims the full balance. */
export function EscheatWalletForm({ userId, balance }: { userId: string; balance: string }) {
  const [state, action] = useActionState(escheatWalletAction, initial);
  const hasFunds = Number(balance) > 0;
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="userId" value={userId} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="adm-kpi-label">Amount</span>
          <input
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder={hasFunds ? balance : "0.00"}
            className="adm-input w-24 text-xs"
          />
        </label>
        <label className="flex flex-col gap-1 flex-1 min-w-[18rem]">
          <span className="adm-kpi-label">Legal basis (required)</span>
          <input
            name="legalBasis"
            autoComplete="off"
            maxLength={1000}
            placeholder="user permanently deported; balance abandoned"
            className="adm-input w-full text-xs"
          />
        </label>
        {hasFunds ? (
          <AdmSubmit variant="danger" pendingLabel="Escheating...">
            Escheat to my wallet
          </AdmSubmit>
        ) : (
          <span className="adm-faint text-[0.7rem]">no balance to claim</span>
        )}
      </div>
      <Msg state={state} />
    </form>
  );
}

/** Per-row refund for a specific contribution (used on the campaign detail view). */
export function RefundContributionButton({ contributionId }: { contributionId: string }) {
  const [state, action] = useActionState(refundContributionAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-1.5">
      <input type="hidden" name="contributionId" value={contributionId} />
      <AdmSubmit variant="danger" pendingLabel="...">
        Refund
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}
