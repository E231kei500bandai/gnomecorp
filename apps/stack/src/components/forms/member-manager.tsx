"use client";

import { useActionState } from "react";
import { inviteMemberAction, updateMemberAction, removeMemberAction, type MemberActionState } from "@/lib/actions/members";
import { SubmitButton } from "@/components/submit-button";
import { McHead } from "@/components/mc-head";
import type { MemberView } from "@/lib/publications";
import { PlayerNameInput } from "@/components/forms/player-name-input";

const initial: MemberActionState = {};

/**
 * The publication's team editor (founder / co-owners only reach this). Lists the
 * founder (read-only, keeps the residual share) and each collaborator with an
 * inline role + revenue-share editor, plus an invite form. The founder's share is
 * always 100 − Σ active member shares, so the "unallocated" figure is what the
 * founder keeps.
 */
export function MemberManager({ publicationId, members, viewerId }: { publicationId: string; members: MemberView[]; viewerId: string }) {
  const activePct = members
    .filter((m) => !m.isFounder && m.status === "ACTIVE")
    .reduce((acc, m) => acc + Number(m.revenueSharePct), 0);
  const remaining = Math.max(0, 100 - activePct);

  return (
    <div className="space-y-4">
      <div className="gf-card divide-y divide-[var(--gf-border)]">
        {members.map((m) => (
          <div key={m.memberId ?? "founder"} className="p-3">
            {m.isFounder ? <FounderRow member={m} viewerId={viewerId} /> : <MemberRow member={m} viewerId={viewerId} />}
          </div>
        ))}
      </div>
      <InviteForm publicationId={publicationId} remaining={remaining} />
    </div>
  );
}

function Identity({ member, viewerId }: { member: MemberView; viewerId: string }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <McHead uuid={member.uuid} name={member.name} size={28} />
      <div className="min-w-0">
        <div className="font-semibold truncate">
          {member.name}
          {member.userId === viewerId && <span className="text-[var(--gf-faint)] font-normal"> (you)</span>}
        </div>
        <div className="text-xs text-[var(--gf-faint)]">
          {roleLabel(member.role)}
          {member.status === "INVITED" ? " · invitation pending" : ""}
        </div>
      </div>
    </div>
  );
}

function FounderRow({ member, viewerId }: { member: MemberView; viewerId: string }) {
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <Identity member={member} viewerId={viewerId} />
      <div className="text-sm text-[var(--gf-muted)] tabular-nums">
        {member.revenueSharePct}% <span className="text-[var(--gf-faint)]">· keeps the remainder</span>
      </div>
    </div>
  );
}

function MemberRow({ member, viewerId }: { member: MemberView; viewerId: string }) {
  const [state, action] = useActionState(updateMemberAction, initial);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Identity member={member} viewerId={viewerId} />
        <form action={removeMemberAction}>
          <input type="hidden" name="memberId" value={member.memberId ?? ""} />
          <SubmitButton
            variant="plain"
            className="text-xs! px-2! py-1!"
            confirm="Remove this member? They keep what they've already earned and stop sharing in new sales."
          >
            Remove
          </SubmitButton>
        </form>
      </div>
      <form action={action} className="flex items-end gap-2 flex-wrap">
        <input type="hidden" name="memberId" value={member.memberId ?? ""} />
        <label className="text-xs">
          <span className="gf-label">Role</span>
          <select name="role" defaultValue={member.role} className="gf-input text-sm!">
            <option value="AUTHOR">Author</option>
            <option value="CO_OWNER">Co-owner</option>
          </select>
        </label>
        <label className="text-xs">
          <span className="gf-label">Revenue %</span>
          <input name="revenueSharePct" inputMode="decimal" defaultValue={member.revenueSharePct} className="gf-input text-sm! w-24!" autoComplete="off" />
        </label>
        <SubmitButton variant="primary" className="text-sm!" pendingLabel="Saving">
          Save
        </SubmitButton>
        {state.error && <span className="text-[var(--gf-danger)] text-xs">{state.error}</span>}
        {state.ok && <span className="text-[var(--gf-primary-dark)] text-xs">Saved.</span>}
      </form>
    </div>
  );
}

function InviteForm({ publicationId, remaining }: { publicationId: string; remaining: number }) {
  const [state, action] = useActionState(inviteMemberAction, initial);
  return (
    <form action={action} className="gf-card p-3 space-y-2">
      <input type="hidden" name="publicationId" value={publicationId} />
      <div className="font-semibold text-sm">Invite a collaborator</div>
      <div className="grid sm:grid-cols-3 gap-2">
        <PlayerNameInput name="playerName" placeholder="Name or UUID" className="gf-input text-sm!" />
        <select name="role" defaultValue="AUTHOR" className="gf-input text-sm!">
          <option value="AUTHOR">Author</option>
          <option value="CO_OWNER">Co-owner</option>
        </select>
        <div className="relative">
          <input name="revenueSharePct" inputMode="decimal" placeholder={`Revenue % (0 to ${remaining.toFixed(2)})`} className="gf-input text-sm! pr-7!" autoComplete="off" />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">%</span>
        </div>
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Inviting">
          Send invite
        </SubmitButton>
        <span className="text-xs text-[var(--gf-faint)]">
          The founder keeps the {remaining.toFixed(2)}% that isn&apos;t allocated.
        </span>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}

function roleLabel(r: string): string {
  return r === "OWNER" ? "Founder" : r === "CO_OWNER" ? "Co-owner" : "Author";
}
