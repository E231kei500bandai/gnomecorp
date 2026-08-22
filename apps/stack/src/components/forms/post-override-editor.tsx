"use client";

import { useActionState } from "react";
import { setPostOverrideAction, type PostFormState } from "@/lib/actions/posts";
import { SubmitButton } from "@/components/submit-button";

const initial: PostFormState = {};

/**
 * Per-post revenue-share override (founder/co-owner). Sets each collaborator's %
 * for THIS post's direct unlock sales only; subscriptions/passes always use the
 * publication's standing split. Blank everywhere = use the standing split. The
 * founder keeps whatever isn't allocated.
 */
export function PostOverrideEditor({
  postId,
  members,
}: {
  postId: string;
  members: { userId: string; name: string; pct: string }[];
}) {
  const [state, action] = useActionState(setPostOverrideAction, initial);
  if (members.length === 0) return null;

  return (
    <form action={action} className="gf-card p-4 space-y-3">
      <input type="hidden" name="postId" value={postId} />
      <input type="hidden" name="memberIds" value={members.map((m) => m.userId).join(",")} />
      <div>
        <h3 className="font-semibold">Revenue split for this post</h3>
        <p className="text-sm text-[var(--gf-muted)]">
          Override the standing split for direct unlocks of this post only. Leave blank to use the publication&apos;s
          standing split; you keep whatever isn&apos;t allocated.
        </p>
      </div>
      <div className="space-y-2">
        {members.map((m) => (
          <div key={m.userId} className="flex items-center justify-between gap-3">
            <span className="text-sm truncate">{m.name}</span>
            <div className="relative w-28 shrink-0">
              <input
                name={`pct_${m.userId}`}
                inputMode="decimal"
                defaultValue={m.pct}
                placeholder=""
                className="gf-input text-sm! pr-7!"
                autoComplete="off"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">%</span>
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Saving">
          Save post split
        </SubmitButton>
        {state.error && <span className="text-[var(--gf-danger)] text-sm">{state.error}</span>}
        {state.ok && state.message && <span className="text-[var(--gf-primary-dark)] text-sm">{state.message}</span>}
      </div>
    </form>
  );
}
