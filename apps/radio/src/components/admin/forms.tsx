"use client";

import { clsx } from "clsx";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { ReactNode } from "react";

/**
 * Studio form vocabulary, same convention as apps/pay and apps/fundme: a server
 * action takes (prev: AdminActionState, formData: FormData) and returns
 * AdminActionState, and a form binds it with useActionState.
 *
 *   <ActionForm action={pullTrackAction}>
 *     <input type="hidden" name="id" value={id} />
 *     <AdmSubmit variant="danger">Pull</AdmSubmit>
 *   </ActionForm>
 *
 * requireWrite inside the action is the authz boundary. Hiding a button is
 * cosmetic, so nothing here is load-bearing for access control.
 */

export interface AdminActionState {
  message?: string;
  error?: string;
}

export type AdminAction = (prev: AdminActionState, formData: FormData) => Promise<AdminActionState>;

const EMPTY: AdminActionState = {};

export function AdmSubmit({
  children,
  pendingLabel,
  variant = "default",
  disabled,
  title,
}: {
  children: ReactNode;
  pendingLabel?: string;
  variant?: "default" | "primary" | "danger" | "pos";
  disabled?: boolean;
  title?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      title={title}
      className={clsx(
        "adm-btn",
        variant === "primary" && "adm-btn-primary",
        variant === "danger" && "adm-btn-danger",
        variant === "pos" && "adm-btn-pos",
      )}
    >
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}

export function Msg({ state }: { state: AdminActionState }) {
  if (state.error) return <span className="adm-neg text-xs">{state.error}</span>;
  if (state.message) return <span className="adm-pos text-xs">{state.message}</span>;
  return null;
}

/**
 * Binds an action, renders its children, and puts the result message beside them.
 *
 * `className` REPLACES the default row layout rather than adding to it, because a
 * form full of stacked fields wants a grid and would otherwise fight the flex row.
 */
export function ActionForm({
  action,
  children,
  className,
  msgClassName,
}: {
  action: AdminAction;
  children: ReactNode;
  className?: string;
  msgClassName?: string;
}) {
  const [state, formAction] = useActionState(action, EMPTY);
  return (
    <form action={formAction} className={className ?? "flex flex-wrap items-end gap-2"}>
      {children}
      <span className={msgClassName}>
        <Msg state={state} />
      </span>
    </form>
  );
}

/** A one-button form for the many single-verb controls (requeue, pin, recompile). */
export function ActionButton({
  action,
  fields,
  children,
  pendingLabel,
  variant = "default",
  confirm,
  title,
  className,
}: {
  action: AdminAction;
  fields?: Record<string, string | number | undefined | null>;
  children: ReactNode;
  pendingLabel?: string;
  variant?: "default" | "primary" | "danger" | "pos";
  /** Browser confirm text. Used only where the action is hard to undo. */
  confirm?: string;
  title?: string;
  className?: string;
}) {
  const [state, formAction] = useActionState(action, EMPTY);
  return (
    <form
      action={formAction}
      className={clsx("flex items-center gap-2", className)}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {Object.entries(fields ?? {}).map(([k, v]) =>
        v === undefined || v === null ? null : <input key={k} type="hidden" name={k} value={String(v)} />,
      )}
      <AdmSubmit variant={variant} pendingLabel={pendingLabel} title={title}>
        {children}
      </AdmSubmit>
      <Msg state={state} />
    </form>
  );
}

/** Label above a control, with any explanation behind the ? rather than inline. */
export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={clsx("flex flex-col gap-1", className)}>
      <span className="adm-kpi-label" title={hint}>
        {label}
        {hint ? " ?" : ""}
      </span>
      {children}
    </label>
  );
}

export function Check({
  name,
  label,
  defaultChecked,
  hint,
}: {
  name: string;
  label: ReactNode;
  defaultChecked?: boolean;
  hint?: string;
}) {
  return (
    <label className="flex items-center gap-2 text-xs" title={hint}>
      <input type="checkbox" name={name} defaultChecked={defaultChecked} value="on" />
      <span>
        {label}
        {hint ? " ?" : ""}
      </span>
    </label>
  );
}
