import type { MetadataRoute } from "next";
import { prisma } from "@/lib/db";
import { VISIBLE_OWNER } from "@/lib/moderation";

const BASE = "https://gnomestack.com";

// Generated at request time: the publication/post list needs the DB, which is not
// reachable during the build (so this must not be statically prerendered).
export const dynamic = "force-dynamic";

/** Public routes + every ACTIVE publication and its published posts. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const staticRoutes: MetadataRoute.Sitemap = ["", "/posts", "/leaderboard", "/about", "/terms", "/privacy"].map((p) => ({
    url: `${BASE}${p}`,
    lastModified: now,
    changeFrequency: "daily",
    priority: p === "" ? 1 : 0.5,
  }));

  let dynamicRoutes: MetadataRoute.Sitemap = [];
  try {
    const pubs = await prisma.publication.findMany({
      where: { status: "ACTIVE", aiFlaggedAt: null, owner: VISIBLE_OWNER },
      take: 1000,
      select: {
        slug: true,
        updatedAt: true,
        posts: {
          where: { status: "PUBLISHED", aiFlaggedAt: null, moderation: "NONE", author: VISIBLE_OWNER },
          select: { slug: true, updatedAt: true },
          take: 1000,
        },
      },
    });
    dynamicRoutes = pubs.flatMap((p) => [
      { url: `${BASE}/p/${p.slug}`, lastModified: p.updatedAt, changeFrequency: "daily" as const, priority: 0.7 },
      ...p.posts.map((post) => ({
        url: `${BASE}/p/${p.slug}/${post.slug}`,
        lastModified: post.updatedAt,
        changeFrequency: "weekly" as const,
        priority: 0.6,
      })),
    ]);
  } catch {
    // DB unreachable - still serve the static routes rather than 500.
  }

  return [...staticRoutes, ...dynamicRoutes];
}
