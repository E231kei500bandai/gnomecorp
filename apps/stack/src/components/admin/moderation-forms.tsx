"use client";

import { useActionState } from "react";
import { postModerationAction, userModerationAction } from "@/lib/actions/moderation";
import type { AdminActionState } from "@/lib/actions/admin";
import { AdmSubmit, ActionMsg } from "@/components/admin/action-form";

/**
 * Suspend / Ban / Restore controls for a post or a user. Multiple submit buttons in
 * one form carry the action via name/value; the optional reason rides along. Both
 * bind their server action (which re-checks the write area) so a hidden button is
 * never the security boundary.
 */

const initial: AdminActionState = {};

export function PostModerationForm({ postId, moderation }: { postId: string; moderation: string }) {
  const [state, action] = useActionState(postModerationAction, initial);
  const moderated = moderation !== "NONE";
  return (
    <form action={action} className="flex flex-wrap items-center gap-1.5">
      <input type="hidden" name="postId" value={postId} />
      <input name="reason" placeholder="reason" className="adm-input text-xs w-28" autoComplete="off" />
      {!moderated && (
        <AdmSubmit name="action" value="SUSPEND" variant="danger" pendingLabel="Working" confirm="Suspend this post? It will be hidden from the public.">
          Suspend
        </AdmSubmit>
      )}
      {moderation !== "BANNED" && (
        <AdmSubmit name="action" value="BAN" variant="danger" pendingLabel="Working" confirm="Ban this post? This is a permanent takedown.">
          Ban
        </AdmSubmit>
      )}
      {moderated && (
        <AdmSubmit name="action" value="RESTORE" variant="primary" pendingLabel="Working">
          Restore
        </AdmSubmit>
      )}
      <ActionMsg state={state} />
    </form>
  );
}

export function UserModerationForm({ userId, moderation }: { userId: string; moderation: string }) {
  const [state, action] = useActionState(userModerationAction, initial);
  const moderated = moderation !== "NONE";
  return (
    <form action={action} className="flex flex-wrap items-center gap-1.5">
      <input type="hidden" name="userId" value={userId} />
      <input name="reason" placeholder="reason (shown to the user)" className="adm-input text-xs w-48" autoComplete="off" />
      {!moderated && (
        <AdmSubmit
          name="action"
          value="SUSPEND"
          variant="danger"
          pendingLabel="Working"
          confirm="Suspend this user? They'll be locked out of the site and all their publications and posts hidden."
        >
          Suspend
        </AdmSubmit>
      )}
      {moderation !== "BANNED" && (
        <AdmSubmit
          name="action"
          value="BAN"
          variant="danger"
          pendingLabel="Working"
          confirm="Ban this user permanently? Their live sessions end now and they can never sign in again."
        >
          Ban
        </AdmSubmit>
      )}
      {moderated && (
        <AdmSubmit name="action" value="RESTORE" variant="primary" pendingLabel="Working">
          Restore
        </AdmSubmit>
      )}
      <ActionMsg state={state} />
    </form>
  );
}
