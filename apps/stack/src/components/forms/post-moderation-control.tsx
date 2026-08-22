"use client";

import { useActionState } from "react";
import { postModerationAction } from "@/lib/actions/moderation";
import type { AdminActionState } from "@/lib/actions/admin";

/**
 * Site-styled (gf-) Suspend / Ban / Restore control for the post page's admin
 * moderation bar. The /admin/posts roster uses the adm-styled PostModerationForm;
 * this twin exists because the adm-* classes only resolve inside the admin shell.
 * Multiple submit buttons carry the action via name/value; the reason rides along.
 */

const initial: AdminActionState = {};

export function PostModerationControl({ postId, moderation }: { postId: string; moderation: string }) {
  const [state, action] = useActionState(postModerationAction, initial);
  const moderated = moderation !== "NONE";
  const btn = "gf-btn text-xs! px-2! py-1!";
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="postId" value={postId} />
      <input
        name="reason"
        placeholder="reason"
        autoComplete="off"
        className="rounded border border-[var(--gf-border)] bg-[var(--gf-surface)] px-2 py-1 text-xs w-28"
      />
      {!moderated && (
        <button
          type="submit"
          name="action"
          value="SUSPEND"
          className={`${btn} gf-btn-danger`}
          onClick={(e) => { if (!window.confirm("Suspend this post? It will be hidden from the public.")) e.preventDefault(); }}
        >
          Suspend
        </button>
      )}
      {moderation !== "BANNED" && (
        <button
          type="submit"
          name="action"
          value="BAN"
          className={`${btn} gf-btn-danger`}
          onClick={(e) => { if (!window.confirm("Ban this post? This is a permanent takedown.")) e.preventDefault(); }}
        >
          Ban
        </button>
      )}
      {moderated && (
        <button type="submit" name="action" value="RESTORE" className={`${btn} gf-btn-primary`}>
          Restore
        </button>
      )}
      {state.message && <span className="text-xs text-green-600">{state.message}</span>}
      {state.error && <span className="text-xs text-red-600">{state.error}</span>}
    </form>
  );
}
