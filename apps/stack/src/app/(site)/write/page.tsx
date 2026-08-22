import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PageShell } from "@/components/page-shell";
import { EmptyState } from "@/components/empty-state";
import { Emoji } from "@/components/emoji";

export const metadata = { title: "Write" };

/** The one-click "write a post" entry. Resolves which publication to write for and
 *  drops you straight into the editor: none -> start one; one -> its editor; many ->
 *  pick. Collaborations count: a co-owner or author with no publication of their
 *  own still has somewhere to write. */
export default async function WriteEntryPage() {
  const user = await requireUser();
  const [owned, memberRows] = await Promise.all([
    prisma.publication.findMany({
      where: { ownerId: user.id, status: { not: "ARCHIVED" } },
      orderBy: { updatedAt: "desc" },
      select: { slug: true, title: true, description: true },
    }),
    prisma.publicationMember.findMany({
      where: { userId: user.id, status: "ACTIVE", publication: { status: { not: "ARCHIVED" } } },
      orderBy: { createdAt: "asc" },
      select: { publication: { select: { slug: true, title: true, description: true } } },
    }),
  ]);
  const ownedSlugs = new Set(owned.map((p) => p.slug));
  const pubs = [...owned, ...memberRows.map((m) => m.publication).filter((p) => !ownedSlugs.has(p.slug))];

  if (pubs.length === 1) redirect(`/dashboard/${pubs[0].slug}/write`);

  return (
    <PageShell width="reading">
      {pubs.length === 0 ? (
        <EmptyState className="space-y-4">
          <div className="text-4xl" aria-hidden>
            <Emoji e="✍️" />
          </div>
          <h1 className="gf-display text-2xl text-[var(--gf-text)]">Start a publication to write</h1>
          <p>
            Posts live inside a publication.
          </p>
          <Link href="/start" className="gf-btn gf-btn-primary">
            Create a publication
          </Link>
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <div>
            <h1 className="gf-display text-2xl">New post</h1>
            <p className="text-[var(--gf-muted)] mt-1">Which publication are you writing for?</p>
          </div>
          <div className="space-y-2">
            {pubs.map((p) => (
              <Link
                key={p.slug}
                href={`/dashboard/${p.slug}/write`}
                className="gf-card p-4 flex items-center justify-between gap-3 transition-shadow hover:shadow-md"
              >
                <div className="min-w-0">
                  <div className="font-bold truncate">{p.title}</div>
                  <div className="text-sm text-[var(--gf-muted)] truncate">{p.description}</div>
                </div>
                <span className="gf-btn gf-btn-primary text-sm shrink-0">Write →</span>
              </Link>
            ))}
          </div>
        </div>
      )}
    </PageShell>
  );
}
