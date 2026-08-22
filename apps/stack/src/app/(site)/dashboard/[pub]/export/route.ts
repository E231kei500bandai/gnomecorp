import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getPublicationForEdit } from "@/lib/publications";
import { getPublicationSubscribers } from "@/lib/creator-stats";

// Owner-scoped exports, gated to founders/co-owners of THIS publication:
// the subscriber CSV (default) or every post as one Markdown file (?what=posts),
// because on a writing platform the work itself is the asset worth carrying out.
export const dynamic = "force-dynamic";

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export async function GET(req: Request, { params }: { params: Promise<{ pub: string }> }) {
  const { pub } = await params;
  const user = await requireUser();
  const edit = await getPublicationForEdit(pub, user.id);
  if (!edit) return new NextResponse("Not found", { status: 404 });

  if (new URL(req.url).searchParams.get("what") === "posts") {
    const posts = await prisma.post.findMany({
      where: { publicationId: edit.id },
      orderBy: { createdAt: "asc" },
      select: { title: true, subtitle: true, slug: true, status: true, visibility: true, publishedAt: true, createdAt: true, tags: true, body: true },
    });
    const md = posts
      .map((p) => {
        const meta = [
          `slug: ${p.slug}`,
          `status: ${p.status}`,
          `visibility: ${p.visibility}`,
          p.publishedAt ? `published: ${p.publishedAt.toISOString()}` : `created: ${p.createdAt.toISOString()}`,
          p.tags.length ? `tags: ${p.tags.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join("\n");
        return `# ${p.title}\n\n${p.subtitle ? `${p.subtitle}\n\n` : ""}<!--\n${meta}\n-->\n\n${p.body}`;
      })
      .join("\n\n---\n\n");
    return new NextResponse(md || "# No posts yet\n", {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${edit.slug}-posts.md"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const subs = await getPublicationSubscribers(edit.id, 10000);
  const header = "name,tier,interval,price,status,since";
  const lines = subs.map((s) =>
    [s.name, s.tierName, s.interval, s.price, s.status, s.since.slice(0, 10)].map(csvCell).join(","),
  );
  const csv = [header, ...lines].join("\n");

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${edit.slug}-subscribers.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
