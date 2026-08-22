import { prisma } from "@/lib/db";
import { VISIBLE_OWNER } from "@/lib/moderation";

// Site-wide RSS firehose: every published post across all live publications,
// for community Discord bots and readers who want one "everything" feed.
// Per-publication feeds live at /p/[pub]/rss.xml.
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

export async function GET() {
  const posts = await prisma.post.findMany({
    where: { status: "PUBLISHED", moderation: "NONE", author: VISIBLE_OWNER, publication: { status: "ACTIVE", owner: VISIBLE_OWNER } },
    orderBy: { publishedAt: "desc" },
    take: 50,
    select: {
      slug: true,
      title: true,
      subtitle: true,
      publishedAt: true,
      visibility: true,
      publication: { select: { slug: true, title: true } },
    },
  });

  const items = posts
    .map((p) => {
      const url = `${BASE}/p/${p.publication.slug}/${p.slug}`;
      const date = p.publishedAt ? new Date(p.publishedAt).toUTCString() : "";
      const paid = p.visibility !== "FREE";
      return [
        "    <item>",
        `      <title>${esc(paid ? `[Paid] ${p.title}` : p.title)}</title>`,
        `      <link>${url}</link>`,
        `      <guid isPermaLink="true">${url}</guid>`,
        p.subtitle ? `      <description>${esc(p.subtitle)}</description>` : "",
        `      <source url="${BASE}/p/${p.publication.slug}/rss.xml">${esc(p.publication.title)}</source>`,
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
    <title>Gnomestack - all posts</title>
    <link>${BASE}/posts</link>
    <atom:link href="${BASE}/rss.xml" rel="self" type="application/rss+xml"/>
    <description>Every post published on Gnomestack, newest first.</description>
${items}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=600" },
  });
}
