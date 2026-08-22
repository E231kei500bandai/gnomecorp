import { prisma } from "@/lib/db";
import { VISIBLE_OWNER, isModerated, isServingStatus } from "@/lib/moderation";

// Per-publication RSS feed (the faithful "get every post" channel, since there's no email).
export const dynamic = "force-dynamic";

const BASE = "https://gnomestack.com";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function GET(_req: Request, { params }: { params: Promise<{ pub: string }> }) {
  const { pub: slug } = await params;
  const pub = await prisma.publication.findUnique({
    where: { slug },
    select: {
      title: true,
      description: true,
      status: true,
      owner: { select: { moderation: true } },
      posts: {
        where: { status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER },
        orderBy: { publishedAt: "desc" },
        take: 30,
        select: { slug: true, title: true, subtitle: true, publishedAt: true, visibility: true },
      },
    },
  });
  // PAUSED/ARCHIVED publications stay publicly readable (their pages advertise
  // this feed); suspended / banned / not-yet-approved ones (or a moderated owner)
  // don't serve content.
  const serves = pub && isServingStatus(pub.status) && !isModerated(pub.owner.moderation);
  if (!serves) return new Response("Not found", { status: 404 });

  const items = pub.posts
    .map((p) => {
      const url = `${BASE}/p/${slug}/${p.slug}`;
      const date = p.publishedAt ? new Date(p.publishedAt).toUTCString() : "";
      const paid = p.visibility !== "FREE";
      return [
        "    <item>",
        `      <title>${esc(paid ? `[Paid] ${p.title}` : p.title)}</title>`,
        `      <link>${url}</link>`,
        `      <guid isPermaLink="true">${url}</guid>`,
        p.subtitle ? `      <description>${esc(p.subtitle)}</description>` : "",
        paid ? `      <category>paid</category>` : "",
        date ? `      <pubDate>${date}</pubDate>` : "",
        "    </item>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(pub.title)}</title>
    <link>${BASE}/p/${slug}</link>
    <atom:link href="${BASE}/p/${slug}/rss.xml" rel="self" type="application/rss+xml"/>
    <description>${esc(pub.description)}</description>
${items}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=600" },
  });
}
