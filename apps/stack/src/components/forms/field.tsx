import type { ReactNode } from "react";

/** Labeled form field with an optional hint line (was copy-pasted into four forms). */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="gf-label">{label}</label>
      {children}
      {hint && <p className="text-xs text-[var(--gf-faint)] mt-1">{hint}</p>}
    </div>
  );
}
