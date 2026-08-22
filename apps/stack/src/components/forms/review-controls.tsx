"use client";

import { useRef } from "react";
import { approvePostAction, rejectPostAction } from "@/lib/actions/posts";
import { SubmitButton } from "@/components/submit-button";

/** Approve → publish, or send a pending submission back to its author (founder/co-owner).
 *  Sending back asks for an optional note, which reaches the author as a notification. */
export function ReviewControls({ postId }: { postId: string }) {
  const reasonRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex items-center gap-2 shrink-0">
      <form action={approvePostAction}>
        <input type="hidden" name="postId" value={postId} />
        <SubmitButton variant="primary" className="text-xs! px-2! py-1!">
          Approve &amp; publish
        </SubmitButton>
      </form>
      <form
        action={rejectPostAction}
        onSubmit={(e) => {
          const note = window.prompt("Send this post back to the author as a draft?\n\nOptional note for the author (they see it in their notifications):", "");
          if (note === null) {
            e.preventDefault();
            return;
          }
          if (reasonRef.current) reasonRef.current.value = note;
        }}
      >
        <input type="hidden" name="postId" value={postId} />
        <input type="hidden" name="reason" ref={reasonRef} />
        <SubmitButton variant="plain" className="text-xs! px-2! py-1!">
          Send back
        </SubmitButton>
      </form>
    </div>
  );
}
