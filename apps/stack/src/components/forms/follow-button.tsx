"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { clsx } from "clsx";
import { followAction, unfollowAction } from "@/lib/actions/subscriptions";

/**
 * Free follow/unfollow toggle for a publication (feed membership). The actions
 * are plain void server actions that revalidate the page; we also router.refresh
 * so the header / counts update in place. Signed-out viewers are routed to sign
 * in.
 */
export function FollowButton({
  publicationId,
  slug,
  following,
  authed,
  className,
}: {
  publicationId: string;
  slug: string;
  following: boolean;
  authed: boolean;
  className?: string;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function toggle() {
    if (!authed) {
      // Carry the current page so sign-in lands the reader back here.
      router.push(`/signin?from=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    const fd = new FormData();
    fd.set("publicationId", publicationId);
    fd.set("slug", slug);
    startTransition(async () => {
      await (following ? unfollowAction(fd) : followAction(fd));
      router.refresh();
    });
  }

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={pending}
      aria-pressed={following}
      className={clsx(following ? "gf-btn" : "gf-btn gf-btn-primary", className)}
    >
      {pending ? "Working" : following ? "Following" : "Follow"}
    </button>
  );
}
