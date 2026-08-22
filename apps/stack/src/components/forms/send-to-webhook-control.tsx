"use client";

import { useActionState } from "react";
import { sendPostToWebhookAction, type AdminActionState } from "@/lib/actions/admin";
import { SubmitButton } from "@/components/submit-button";

const initial: AdminActionState = {};

/**
 * Admin-only button on a post's moderation row: pushes the post to the configured
 * news webhook (Site control), which relays it into DemocracyCraft's #news channel
 * as a rich embed, the same way the publication and reader webhooks announce posts.
 * Confirms first since it posts to Discord.
 */
export function SendToWebhookControl({ postId }: { postId: string }) {
  const [state, action] = useActionState(sendPostToWebhookAction, initial);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="postId" value={postId} />
      <SubmitButton
        variant="plain"
        pendingLabel="Sending"
        confirm="Send this post to the DemocracyCraft #news channel?"
        className="text-xs! px-2! py-1!"
      >
        Send to #news
      </SubmitButton>
      {state.message && <span className="text-xs text-[var(--gf-primary)]">{state.message}</span>}
      {state.error && <span className="text-xs text-[var(--gf-danger)]">{state.error}</span>}
    </form>
  );
}
