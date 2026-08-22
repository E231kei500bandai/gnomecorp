"use client";

import { setPostFeaturedAction, setPublicationFeaturedAction } from "@/lib/actions/admin";
import { SubmitButton } from "@/components/submit-button";

/**
 * Admin-only toggle to feature (or unfeature) a post or publication for the
 * home-page spotlight + "Featured" rails. Rendered only to admins; the action
 * re-checks admin. Mirrors AiFlagControl.
 */
export function FeatureControl({ kind, id, featured }: { kind: "post" | "publication"; id: string; featured: boolean }) {
  const action = kind === "post" ? setPostFeaturedAction : setPublicationFeaturedAction;
  const idField = kind === "post" ? "postId" : "publicationId";
  return (
    <form action={action}>
      <input type="hidden" name={idField} value={id} />
      <input type="hidden" name="flag" value={(!featured).toString()} />
      <SubmitButton variant={featured ? "plain" : "primary"} className="text-xs! px-2! py-1!">
        {featured ? "Unfeature" : `Feature ${kind}`}
      </SubmitButton>
    </form>
  );
}
