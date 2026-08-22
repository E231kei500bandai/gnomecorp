import Link from "next/link";
import { sizedUpload } from "@/lib/cover";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getAuthorProfile } from "@/lib/publications";
import { getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { isModerated, moderationLabel } from "@/lib/moderation";
import { McHead } from "@/components/mc-head";
import { AuthorName } from "@/components/author-name";
import { PostRow } from "@/components/post-row";
import { EmptyState } from "@/components/empty-state";
import { Emoji } from "@/components/emoji";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const a = await getAuthorProfile(id);
  if (!a) return { title: "Author not found" };
  if (isModerated(a.moderation)) return { title: "Not available", robots: { index: false } };
  const url = `/u/${a.handle ?? a.id}`;
  return {
    title: `${a.name} on Gnomestack`,
    description: a.bio ?? `Publications and posts by ${a.name} on Gnomestack.`,
    alternates: { canonical: url },
    openGraph: { type: "profile", url, siteName: "Gnomestack", title: a.name, description: a.bio ?? undefined },
  };
}

export default async function AuthorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await getAuthorProfile(id);
  if (!a) notFound();

  // A suspended/banned writer's profile is hidden from the public; admins still see
  // it (with a banner) to review.
  const viewer = await getCurrentUser();
  const isAdmin = isSiteAdmin(viewer?.role);
  if (isModerated(a.moderation) && !isAdmin) notFound();

  return (
    <div className="max-w-3xl mx-auto px-4 py-10 space-y-8">
      {isModerated(a.moderation) && (
        <div className="rounded-lg border-l-4 border-red-500 bg-[var(--gf-surface-2)] px-4 py-3 text-sm">
          <span aria-hidden><Emoji e="🚫" /></span> This account is {moderationLabel(a.moderation)}. Their publications and
          posts are hidden from the public; you can see this because you&apos;re an admin.
        </div>
      )}
      <header className="flex items-center gap-4">
        <McHead uuid={a.uuid} name={a.name} size={64} />
        <div className="min-w-0">
          <h1 className="gf-display text-3xl sm:text-4xl">
            <AuthorName name={a.name} cosmetics={a.cosmetics} />
          </h1>
          {a.handle && <p className="text-sm text-[var(--gf-faint)]">@{a.handle}</p>}
          {a.bio && <p className="text-[var(--gf-muted)] mt-1">{a.bio}</p>}
        </div>
      </header>

      {a.publications.length > 0 && (
        <section className="space-y-3">
          <h2 className="gf-serif text-xl font-bold">Publications</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {a.publications.map((p) => (
              <Link
                key={p.slug}
                href={`/p/${p.slug}`}
                className="gf-card p-4 flex items-center gap-3 hover:shadow-md transition-shadow"
              >
                {p.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={sizedUpload(p.logoUrl, 320)} alt="" loading="lazy" decoding="async" className="w-12 h-12 rounded-lg object-cover border border-[var(--gf-border)] shrink-0" />
                ) : (
                  <div className="w-12 h-12 rounded-lg bg-[var(--gf-surface-2)] flex items-center justify-center text-xl shrink-0" aria-hidden>
                    <Emoji e="🍄" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="font-bold truncate">{p.title}</div>
                  <div className="text-xs text-[var(--gf-faint)] tabular-nums">
                    {p.role} · {p.subscriberCount.toLocaleString()} subscriber{p.subscriberCount === 1 ? "" : "s"}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {a.posts.length > 0 && (
        <section className="space-y-3">
          <h2 className="gf-serif text-xl font-bold">Recent posts</h2>
          <ul className="gf-card divide-y divide-[var(--gf-border)]">
            {a.posts.map((p) => (
              <li key={`${p.pubSlug}/${p.slug}`}>
                <PostRow
                  href={`/p/${p.pubSlug}/${p.slug}`}
                  title={p.title}
                  context={p.publicationTitle}
                  dateIso={p.publishedAt}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {a.publications.length === 0 && a.posts.length === 0 && (
        <EmptyState>No publications or posts yet.</EmptyState>
      )}
    </div>
  );
}
