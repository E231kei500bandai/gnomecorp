import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getPostForEdit } from "@/lib/posts";
import { getPublicationForWrite, getPostOverrideMembers } from "@/lib/publications";
import { getSiteSettings } from "@/lib/site-settings";
import { PostEditor } from "@/components/forms/post-editor";
import { PostOverrideEditor } from "@/components/forms/post-override-editor";

export const metadata: Metadata = { title: "Edit post" };

export default async function EditPostPage({
  params,
  searchParams,
}: {
  params: Promise<{ pub: string; postId: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const { postId } = await params;
  const { saved } = await searchParams;
  const user = await requireUser();

  const post = await getPostForEdit(postId, user.id);
  if (!post) notFound(); // missing, or not this user's post

  // Need the publication's per-post toggle to show the unlock-price field.
  const publication = await getPublicationForWrite(post.publicationSlug, user.id);
  if (!publication) notFound();

  // Per-post revenue-share override editor (founder/co-owner, when per-post pricing is on).
  const overrideMembers =
    publication.canPublishDirectly && publication.perPostEnabled
      ? await getPostOverrideMembers(post.id, post.publicationId)
      : [];
  const settings = await getSiteSettings();

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <div>
        <Link href={`/dashboard/${post.publicationSlug}`} className="gf-link text-sm">
          ← Back to manage
        </Link>
        <h1 className="text-3xl font-extrabold mt-2">{post.status === "PUBLISHED" ? "Edit post" : "Edit draft"}</h1>
        <p className="text-[var(--gf-muted)] mt-1">
          {post.status === "PUBLISHED"
            ? "This post is live. Changes save immediately."
            : post.canPublishDirectly
              ? "Save your changes as a draft, or publish it live."
              : "Save your changes as a draft, or submit it for review."}
        </p>
      </div>
      {saved === "1" && (
        <p className="gf-inset px-4 py-2.5 text-sm text-[var(--gf-primary-dark)] font-medium" role="status">
          Draft saved.
        </p>
      )}
      <PostEditor
        publicationId={post.publicationId}
        publicationSlug={post.publicationSlug}
        perPostEnabled={publication.perPostEnabled}
        canPublishDirectly={post.canPublishDirectly}
        mediaEnabled={settings?.postMediaEnabled ?? true}
        tierOptions={publication.tierOptions}
        post={post}
      />
      {overrideMembers.length > 0 && <PostOverrideEditor postId={post.id} members={overrideMembers} />}
    </div>
  );
}
