import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getPublicationForWrite } from "@/lib/publications";
import { getSiteSettings } from "@/lib/site-settings";
import { PostEditor } from "@/components/forms/post-editor";

export const metadata: Metadata = { title: "Write a post" };

export default async function WritePostPage({ params }: { params: Promise<{ pub: string }> }) {
  const { pub } = await params;
  const user = await requireUser();
  const publication = await getPublicationForWrite(pub, user.id);
  if (!publication) notFound();
  const settings = await getSiteSettings();

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <div>
        <Link href={`/dashboard/${publication.slug}`} className="gf-link text-sm">
          ← Back to manage
        </Link>
        <h1 className="text-3xl font-extrabold mt-2">New post</h1>
        <p className="text-[var(--gf-muted)] mt-1">
          Writing for <span className="font-semibold">{publication.title}</span>.{" "}
          {publication.canPublishDirectly ? "Save a draft, or publish it live." : "Save a draft, or submit it for review."}
        </p>
      </div>
      <PostEditor
        publicationId={publication.id}
        publicationSlug={publication.slug}
        perPostEnabled={publication.perPostEnabled}
        canPublishDirectly={publication.canPublishDirectly}
        mediaEnabled={settings?.postMediaEnabled ?? true}
        tierOptions={publication.tierOptions}
      />
    </div>
  );
}
