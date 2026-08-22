"use client";

import { useEffect, useRef } from "react";

/** Fires a single view beacon when the post page mounts on the client. Rendered
 *  only for published posts; the API route skips the owner's own views. */
export function ViewTracker({ postId }: { postId: string }) {
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    fetch(`/api/posts/${postId}/view`, { method: "POST", keepalive: true }).catch(() => {});
  }, [postId]);
  return null;
}
