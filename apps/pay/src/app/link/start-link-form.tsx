"use client";

import { useActionState } from "react";
import { startLinkAction, type StartLinkState } from "@/lib/actions/link";

/** The "Start linking" button with inline feedback (e.g. the amount pool is exhausted). */
export function StartLinkForm() {
  const [state, action, pending] = useActionState<StartLinkState, FormData>(startLinkAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <button disabled={pending} className="gf-btn gf-btn-primary">
        {pending ? "Starting" : "Start linking"}
      </button>
      {state.error ? <p className="text-xs text-[color:var(--gf-danger)]">{state.error}</p> : null}
    </form>
  );
}
