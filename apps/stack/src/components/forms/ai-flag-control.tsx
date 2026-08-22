"use client";

import { setPostAiFlagAction, setPublicationAiFlagAction } from "@/lib/actions/admin";
import { SubmitButton } from "@/components/submit-button";

/**
 * Admin-only toggle to tag (or untag) a post or a whole publication with the
 * "AI slop" badge. Rendered only to site admins; the action also re-checks admin.
 */
export function AiFlagControl({ kind, id, flagged }: { kind: "post" | "publication"; id: string; flagged: boolean }) {
  const action = kind === "post" ? setPostAiFlagAction : setPublicationAiFlagAction;
  const idField = kind === "post" ? "postId" : "publicationId";
  return (
    <form action={action}>
      <input type="hidden" name={idField} value={id} />
      <input type="hidden" name="flag" value={(!flagged).toString()} />
      <SubmitButton variant={flagged ? "plain" : "danger"} className="text-xs! px-2! py-1!">
        {flagged ? "Remove AI slop tag" : `Tag ${kind} as AI slop`}
      </SubmitButton>
    </form>
  );
}
