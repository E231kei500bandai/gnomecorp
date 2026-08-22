"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { toggleBookmarkAction } from "@/lib/actions/posts";
import { Emoji } from "@/components/emoji";

/** Save/unsave a post to the library's Saved list. Signed-out viewers go to
 *  sign-in carrying the post as the return path. */
export function BookmarkButton({
  postId,
  saved,
  authed,
  className,
}: {
  postId: string;
  saved: boolean;
  authed: boolean;
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function toggle() {
    if (!authed) {
      router.push(`/signin?from=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    const fd = new FormData();
    fd.set("postId", postId);
    startTransition(async () => {
      await toggleBookmarkAction(fd);
      router.refresh();
    });
  }

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={pending}
      aria-pressed={saved}
      title={saved ? "Remove from your Saved posts" : "Save to your library"}
      className={clsx("gf-btn text-sm! px-3! py-1.5!", className)}
    >
      {pending ? "Saving" : saved ? <><Emoji e="🔖" /> Saved</> : <><Emoji e="🔖" /> Save</>}
    </button>
  );
}
