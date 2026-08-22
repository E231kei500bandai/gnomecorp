"use client";

import { useActionState } from "react";
import {
  publicationAdminAction,
  removeCommentMediaAction,
  deleteCommentAdminAction,
  removePostMediaAction,
  removeAwardAction,
  setCommentMediaEnabledAction,
  setPostMediaEnabledAction,
  setAwardsEnabledAction,
  setAdminWebhookAction,
  type AdminActionState,
} from "@/lib/actions/admin";
import { sweepUnattributedAction, retryWithdrawalsAction, attributeUnattributedAction } from "@/lib/actions/admin/treasury";
import { PlayerNameInput } from "@/components/forms/player-name-input";
import { AdmSubmit, ActionMsg, ToggleControlForm, RemoveMediaForm } from "@/components/admin/action-form";

const initial: AdminActionState = {};

export function SweepUnattributedForm() {
  const [state, action] = useActionState(sweepUnattributedAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <AdmSubmit pendingLabel="Sweeping">Sweep unattributed → operating</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}

export function RetryWithdrawalsForm() {
  const [state, action] = useActionState(retryWithdrawalsAction, initial);
  return (
    <form action={action} className="flex items-center gap-2 flex-wrap">
      <AdmSubmit pendingLabel="Retrying">Retry stuck outflows</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}

export function AttributeUnattributedForm({
  postingId,
  amount,
  suggestion,
}: {
  postingId: string;
  amount: string;
  suggestion: { userId: string; label: string; basis: string } | null;
}) {
  const [state, action] = useActionState(attributeUnattributedAction, initial);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="postingId" value={postingId} />
      {suggestion ? (
        <span className="adm-faint text-[0.7rem]">
          → <span className="adm-pos">{suggestion.label}</span> <span className="adm-dim">({suggestion.basis})</span>
        </span>
      ) : (
        <span className="adm-faint text-[0.7rem]">no automatic match, paste a user id</span>
      )}
      <div className="flex items-center gap-2">
        <PlayerNameInput
          name="userId"
          search="users"
          defaultValue={suggestion?.userId ?? ""}
          defaultLabel={suggestion?.label}
          variant="adm"
          className="adm-input w-44 text-xs"
          placeholder="name / uuid / discord / id"
        />
        <AdmSubmit pendingLabel="Crediting">Credit ${amount}</AdmSubmit>
      </div>
      <ActionMsg state={state} />
    </form>
  );
}

export function PublicationActionForm({
  publicationId,
  action: act,
  label,
  variant,
}: {
  publicationId: string;
  action: string;
  label: string;
  variant?: "default" | "primary" | "danger";
}) {
  const [state, action] = useActionState(publicationAdminAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="publicationId" value={publicationId} />
      <input type="hidden" name="action" value={act} />
      <AdmSubmit variant={variant} pendingLabel="Working">
        {label}
      </AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}

/** Soft-remove a single comment attachment (hides it + unlinks the file). */
export function RemoveCommentMediaForm({ mediaId }: { mediaId: string }) {
  return <RemoveMediaForm action={removeCommentMediaAction} mediaId={mediaId} />;
}

/** Soft-remove a single inline post-media item from the moderation feed. */
export function RemovePostMediaForm({ mediaId }: { mediaId: string }) {
  return <RemoveMediaForm action={removePostMediaAction} mediaId={mediaId} />;
}

/** Delete the whole comment (text + all its attachments) from the moderation feed. */
export function DeleteCommentForm({ commentId }: { commentId: string }) {
  const [state, action] = useActionState(deleteCommentAdminAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="commentId" value={commentId} />
      <AdmSubmit pendingLabel="Deleting">Delete comment</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}

/** The global kill switch for user image/video uploads on comments (admin "Site control"). */
export function CommentMediaControlForm({ initialEnabled }: { initialEnabled: boolean }) {
  return (
    <ToggleControlForm
      action={setCommentMediaEnabledAction}
      fieldName="commentMediaEnabled"
      initialEnabled={initialEnabled}
      label={<>Allow image &amp; video uploads on comments</>}
      description={
        <>
          When off, the comment box hides its upload option and the server rejects any new attachments. Existing comment
          media stays visible until you remove it from the Comment media feed. Text comments are unaffected.
        </>
      }
    />
  );
}

/** Soft-remove a single reader award from the moderation feed (money is untouched). */
export function RemoveAwardForm({ awardId }: { awardId: string }) {
  const [state, action] = useActionState(removeAwardAction, initial);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="awardId" value={awardId} />
      <AdmSubmit variant="danger" pendingLabel="Removing">Remove</AdmSubmit>
      <ActionMsg state={state} />
    </form>
  );
}

/** The global kill switch for reader awards/tips on posts (admin "Site control"). */
export function AwardsControlForm({ initialEnabled }: { initialEnabled: boolean }) {
  return (
    <ToggleControlForm
      action={setAwardsEnabledAction}
      fieldName="awardsEnabled"
      initialEnabled={initialEnabled}
      label={<>Allow reader awards on posts</>}
      description={
        <>
          When off, the award control is hidden on every post and the server rejects new awards. Awards already given
          stay visible until you remove them from the Awards feed. Removing an award hides it; it does not refund the
          author.
        </>
      }
    />
  );
}

/** Set/clear the DemocracyCraft news webhook (admin "Site control"). Posts can be
 *  pushed to it one at a time from a post's admin moderation row. */
export function AdminWebhookControlForm({ initialUrl }: { initialUrl: string }) {
  const [state, action] = useActionState(setAdminWebhookAction, initial);
  return (
    <form action={action} className="space-y-3">
      <input
        name="adminWebhookUrl"
        type="url"
        defaultValue={initialUrl}
        placeholder="https://discord.com/api/webhooks/"
        className="adm-input w-full text-sm"
        autoComplete="off"
        spellCheck={false}
      />
      <p className="adm-faint text-xs leading-relaxed">
        The Discord webhook that relays posts into the DemocracyCraft #news channel. Posts are pushed to it one at a
        time from the &quot;Send to #news&quot; button on a post&apos;s admin moderation row. Leave blank to use the
        server default.
      </p>
      <div className="flex items-center gap-3">
        <AdmSubmit variant="primary" pendingLabel="Saving">Save webhook</AdmSubmit>
        <ActionMsg state={state} />
      </div>
    </form>
  );
}

/** The global kill switch for inline image/video uploads inside post bodies (admin "Site control"). */
export function PostMediaControlForm({ initialEnabled }: { initialEnabled: boolean }) {
  return (
    <ToggleControlForm
      action={setPostMediaEnabledAction}
      fieldName="postMediaEnabled"
      initialEnabled={initialEnabled}
      label={<>Allow inline image &amp; video in posts</>}
      description={
        <>
          When off, the post editor hides its Insert button and the server rejects new inline uploads. Existing inline
          media stays visible until you remove it from the Post media feed. Writing is otherwise unaffected.
        </>
      }
    />
  );
}
