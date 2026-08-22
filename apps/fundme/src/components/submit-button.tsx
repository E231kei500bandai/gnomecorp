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
}: {
  children: ReactNode;
  pendingLabel?: string;
  variant?: "primary" | "danger" | "gold" | "plain";
  className?: string;
  disabled?: boolean;
}) {
  const { pending } = useFormStatus();
  const variantClass = {
    primary: "mc-btn",
    danger: "mc-btn mc-btn-danger",
    gold: "mc-btn mc-btn-gold",
    plain: "mc-btn mc-btn-plain",
  }[variant];
  return (
    <button type="submit" disabled={pending || disabled} className={clsx(variantClass, className)}>
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
