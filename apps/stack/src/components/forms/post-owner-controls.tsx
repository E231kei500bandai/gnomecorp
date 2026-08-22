"use client";

import Link from "next/link";
import { unpublishPostAction, deletePostAction } from "@/lib/actions/posts";
import { SubmitButton } from "@/components/submit-button";

/**
 * Editor toolbar shown at the top of a post's own page: jump straight to the
 * editor, unpublish back to a draft (managers only), or delete it (with a confirm).
 * Rendered to anyone who may edit the post; `canUnpublish` hides the Unpublish
 * control from authors, who can't take a live post down.
 */
export function PostOwnerControls({
  postId,
  editHref,
  published,
  canUnpublish,
  label = "You can edit this post.",
}: {
  postId: string;
  editHref: string;
  published: boolean;
  canUnpublish: boolean;
  label?: string;
}) {
  return (
    <div className="gf-inset flex flex-wrap items-center gap-3 px-4 py-3">
      <span className="text-sm text-[var(--gf-muted)] mr-auto">{label}</span>
      <Link href={editHref} className="gf-link text-sm">
        Edit
      </Link>
      {published && canUnpublish && (
        <form action={unpublishPostAction}>
          <input type="hidden" name="postId" value={postId} />
          <SubmitButton variant="plain" className="text-xs! px-2! py-1!">
            Unpublish
          </SubmitButton>
        </form>
      )}
      <form
        action={deletePostAction}
        onSubmit={(e) => {
          if (!confirm("Delete this post? This can't be undone.")) e.preventDefault();
        }}
      >
        <input type="hidden" name="postId" value={postId} />
        <SubmitButton variant="danger" className="text-xs! px-2! py-1!">
          Delete
        </SubmitButton>
      </form>
    </div>
  );
}
