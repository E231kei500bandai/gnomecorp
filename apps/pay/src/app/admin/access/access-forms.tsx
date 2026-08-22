"use client";

import { useActionState } from "react";
import { setRoleAction } from "@/lib/actions/access";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const initial: AdminActionState = {};

export function RoleForm({ userId, to }: { userId: string; to: "ADMIN" | "USER" }) {
  const [state, action] = useActionState(setRoleAction, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="role" value={to} />
      <AdmSubmit variant={to === "ADMIN" ? "primary" : "danger"} pendingLabel="Saving">
        {to === "ADMIN" ? "Grant admin" : "Revoke"}
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}
