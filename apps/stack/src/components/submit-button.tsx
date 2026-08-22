"use client";

import { useFormStatus } from "react-dom";
import { clsx } from "clsx";
import type { ReactNode } from "react";

export function SubmitButton({
  children,
  pendingLabel,
  variant = "primary",
  className,
  disabled,
  confirm,
}: {
  children: ReactNode;
  pendingLabel?: string;
  variant?: "primary" | "danger" | "gold" | "plain";
  className?: string;
  disabled?: boolean;
  /** Ask before submitting (native confirm). Use on destructive actions. */
  confirm?: string;
}) {
  const { pending } = useFormStatus();
  const variantClass = {
    primary: "gf-btn gf-btn-primary",
    danger: "gf-btn gf-btn-danger",
    gold: "gf-btn gf-btn-gold",
    plain: "gf-btn",
  }[variant];
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className={clsx(variantClass, className)}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
