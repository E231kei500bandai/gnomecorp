"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { clsx } from "clsx";
import type { AdminActionState } from "@/lib/actions/admin";

/**
 * Shared admin form primitives. Every admin form used to re-roll its own pending
 * button, its own message/error footer, and (for the kill-switches) its own toggle
 * skeleton. These are the single source for all three so the panel's submit/feedback
 * UX stays uniform.
 */

export type AdminAction = (prev: AdminActionState, formData: FormData) => Promise<AdminActionState>;

const initial: AdminActionState = {};

/** Submit button wired to useFormStatus: shows a pending label, supports adm variants,
 *  an optional confirm() gate, and an optional name/value (for multi-outcome forms). */
export function AdmSubmit({
  children,
  pendingLabel,
  variant = "default",
  confirm,
  name,
  value,
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  variant?: "default" | "primary" | "danger";
  confirm?: string;
  name?: string;
  value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending}
      className={clsx("adm-btn", variant === "primary" && "adm-btn-primary", variant === "danger" && "adm-btn-danger")}
      onClick={confirm ? (e) => { if (!window.confirm(confirm)) e.preventDefault(); } : undefined}
    >
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}

/** The success/error footer shared by every admin form. Structural prop type so it
 *  also accepts ReportState and any other {message?, error?} action result. */
export function ActionMsg({ state }: { state: { message?: string; error?: string } }) {
  if (state.message) return <span className="adm-pos text-xs">{state.message}</span>;
  if (state.error) return <span className="adm-neg text-xs">{state.error}</span>;
  return null;
}

/** A single labelled on/off kill-switch backed by a server action. Replaces the
 *  per-switch toggle forms that were copy-pasted one-per-field. */
export function ToggleControlForm({
  action,
  fieldName,
  label,
  description,
  initialEnabled,
  submitLabel = "Save",
}: {
  action: AdminAction;
  fieldName: string;
  label: React.ReactNode;
  description: React.ReactNode;
  initialEnabled: boolean;
  submitLabel?: string;
}) {
  const [state, formAction] = useActionState(action, initial);
  const [enabled, setEnabled] = useState(initialEnabled);
  return (
    <form action={formAction} className="space-y-3">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          name={fieldName}
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="h-4 w-4 accent-[var(--adm-accent)]"
        />
        <span className="text-sm font-semibold">{label}</span>
      </label>
      <p className="adm-faint text-xs leading-relaxed">{description}</p>
      <div className="flex items-center gap-3">
        <AdmSubmit variant="primary" pendingLabel="Saving">{submitLabel}</AdmSubmit>
        <ActionMsg state={state} />
      </div>
    </form>
  );
}

/** Soft-remove one media item (comment attachment or inline post media) by id. The
 *  bound action decides which surface it touches; the markup is identical for both. */
export function RemoveMediaForm({
  action,
  mediaId,
  label = "Remove media",
  pendingLabel = "Removing",
}: {
  action: AdminAction;
  mediaId: string;
  label?: string;
  pendingLabel?: string;
}) {
  const [state, formAction] = useActionState(action, initial);
  return (
    <form action={formAction} className="inline-flex items-center gap-2">
      <input type="hidden" name="mediaId" value={mediaId} />
      <AdmSubmit variant="danger" pendingLabel={pendingLabel}>{label}</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}
