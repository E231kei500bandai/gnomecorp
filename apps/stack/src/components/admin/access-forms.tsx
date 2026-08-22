"use client";

import { useActionState } from "react";
import { setRoleAction, type AccessState } from "@/lib/actions/access";
import { PlayerNameInput } from "@/components/forms/player-name-input";

const ASSIGNABLE = [
  { value: "MODERATOR", label: "Moderator: reports only" },
  { value: "NETWORK_STAFF", label: "Network staff: read-only" },
  { value: "GOVERNMENT_OFFICIAL", label: "Government official: read-only" },
  { value: "LEGAL", label: "Legal: read-only" },
  { value: "ADMIN", label: "Admin: full access" },
];

const initial: AccessState = {};

/** Assign a role. "Grant" mode (no userId) has a user search; "compact" mode
 *  (an existing staff row) edits that user's role inline. */
export function RoleAssignForm({ userId, current, compact }: { userId?: string; current?: string; compact?: boolean }) {
  const [state, action] = useActionState(setRoleAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      {userId ? (
        <input type="hidden" name="userId" value={userId} />
      ) : (
        <PlayerNameInput name="userId" search="users" variant="adm" className="adm-input w-56 text-xs" placeholder="name / uuid / discord / id" />
      )}
      <select name="role" defaultValue={compact ? current : ""} className="adm-select" aria-label="Role">
        {!compact && (
          <option value="" disabled>
            Choose role
          </option>
        )}
        {ASSIGNABLE.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      <button type="submit" className="adm-btn adm-btn-primary">
        {compact ? "Set" : "Assign"}
      </button>
      {state.error && <span className="adm-neg text-xs">{state.error}</span>}
      {state.ok && state.message && <span className="adm-pos text-xs">{state.message}</span>}
    </form>
  );
}

/** Demote a staff member back to a plain USER (removes all access). */
export function RemoveRoleButton({ userId }: { userId: string }) {
  const [state, action] = useActionState(setRoleAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-1">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="role" value="USER" />
      <button type="submit" className="adm-btn adm-btn-danger">
        Remove
      </button>
      {state.error && <span className="adm-neg text-xs">{state.error}</span>}
    </form>
  );
}
