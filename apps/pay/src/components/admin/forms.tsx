"use client";

import { useFormStatus } from "react-dom";
import { clsx } from "clsx";

/**
 * Admin form vocabulary. Convention (same as fundme): a server action takes
 * (prev: AdminActionState, formData: FormData) and returns AdminActionState; the
 * form component binds it with useActionState and renders
 *   <form action={action}><AdmSubmit>Do it</AdmSubmit><Msg state={state} /></form>
 */

export interface AdminActionState {
  message?: string;
  error?: string;
}

export function AdmSubmit({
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

export function Msg({ state }: { state: AdminActionState }) {
  if (state.message) return <span className="adm-pos text-xs">{state.message}</span>;
  if (state.error) return <span className="adm-neg text-xs">{state.error}</span>;
  return null;
}
