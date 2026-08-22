import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";

/**
 * Time-windowed engagement analytics, shared by the admin panel and the creator
 * dashboard. Three grains roll up from the same sources: post → publication →
 * platform.
 *
 * Views come from PostViewDaily (the per-day bucket filled by the view endpoint);
 * the lifetime Post.viewCount has no time dimension. Likes / comments / awards
 * already carry createdAt, so their windows are counted straight from their rows
 * - no new storage. Daily series mirror the money trends in src/lib/admin/trends.ts
 * (SQL date_trunc → JS axis fill) so the admin Bars component renders them as-is.
 *
 * Pure series helpers (fillSeries / sum / sumLast) are exported + unit-tested;
 * the DB readers are thin queries over them.
 */

/** UTC midnight of the FIRST day in an N-day window ending today (inclusive). */
function windowStart(days: number): Date {
  const d = new Date(Date.now() - (days - 1) * 86_400_000);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** The 'YYYY-MM-DD' axis for an N-day window, oldest day first, ending today (UTC). */
export function dailyAxis(days: number, nowMs = Date.now()): string[] {
  const axis: string[] = [];
  for (let i = days - 1; i >= 0; i--) axis.push(new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10));
  return axis;
}

/** Align sparse {day -> value} rows onto a dense axis, missing days as 0. */
export function fillSeries(axis: string[], rows: { d: string; v: number }[]): number[] {
  const m = new Map(rows.map((r) => [r.d, r.v]));
  return axis.map((d) => m.get(d) ?? 0);
}

export const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
/** Sum of the last `n` entries (the most recent days of an oldest-first series). */
export const sumLast = (xs: number[], n: number): number => sum(xs.slice(Math.max(0, xs.length - n)));

/** Recent-window engagement totals for one post or publication. Views carry a 7-
 *  and 30-day figure (the headline metric); the rest are 30-day counts. */
export interface EngagementWindow {
  views7d: number;
  views30d: number;
  likes30d: number;
  comments30d: number;
  awards30d: number;
}

export interface EngagementDetail {
  window: EngagementWindow;
  /** Views per day over the last 30 days, oldest first - for the bar chart. */
  series: { axis: string[]; views: number[] };
}

function toWindow(views: number[], likes30d: number, comments30d: number, awards30d: number): EngagementWindow {
  return { views7d: sumLast(views, 7), views30d: sum(views), likes30d, comments30d, awards30d };
}

/** Per-post analytics: views/day series + windowed view/like/comment/award totals. */
export async function getPostAnalytics(postId: string): Promise<EngagementDetail> {
  const since = windowStart(30);
  const axis = dailyAxis(30);
  const [buckets, likes30d, comments30d, awards30d] = await Promise.all([
    prisma.postViewDaily.findMany({ where: { postId, day: { gte: since } }, select: { day: true, count: true } }),
    prisma.postLike.count({ where: { postId, value: 1, createdAt: { gte: since } } }),
    prisma.postComment.count({ where: { postId, createdAt: { gte: since } } }),
    prisma.postAward.count({ where: { postId, removedAt: null, createdAt: { gte: since } } }),
  ]);
  const views = fillSeries(axis, buckets.map((b) => ({ d: b.day.toISOString().slice(0, 10), v: b.count })));
  return { window: toWindow(views, likes30d, comments30d, awards30d), series: { axis, views } };
}

/** Per-publication analytics: the same shape as a post, aggregated over its posts. */
export async function getPublicationAnalytics(publicationId: string): Promise<EngagementDetail> {
  const since = windowStart(30);
  const axis = dailyAxis(30);
  const [buckets, likes30d, comments30d, awards30d] = await Promise.all([
    prisma.postViewDaily.groupBy({ by: ["day"], where: { day: { gte: since }, post: { publicationId } }, _sum: { count: true } }),
    prisma.postLike.count({ where: { value: 1, createdAt: { gte: since }, post: { publicationId } } }),
    prisma.postComment.count({ where: { createdAt: { gte: since }, post: { publicationId } } }),
    prisma.postAward.count({ where: { removedAt: null, createdAt: { gte: since }, post: { publicationId } } }),
  ]);
  const views = fillSeries(axis, buckets.map((b) => ({ d: b.day.toISOString().slice(0, 10), v: b._sum.count ?? 0 })));
  return { window: toWindow(views, likes30d, comments30d, awards30d), series: { axis, views } };
}

/** Recent (windowed) view totals for many posts at once: postId -> views. For
 *  list columns (admin posts table, dashboard post list). */
export async function getRecentViewsByPost(postIds: string[], days = 30): Promise<Map<string, number>> {
  if (postIds.length === 0) return new Map();
  const rows = await prisma.postViewDaily.groupBy({
    by: ["postId"],
    where: { postId: { in: postIds }, day: { gte: windowStart(days) } },
    _sum: { count: true },
  });
  return new Map(rows.map((r) => [r.postId, r._sum.count ?? 0]));
}

/** Recent (windowed) view totals for many publications at once: publicationId ->
 *  views. PostViewDaily has no publicationId, so this joins through Post. */
export async function getRecentViewsByPublication(publicationIds: string[], days = 30): Promise<Map<string, number>> {
  if (publicationIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ pid: string; v: string }[]>`
    SELECT p."publicationId" pid, COALESCE(SUM(d."count"), 0)::text v
    FROM "PostViewDaily" d JOIN "Post" p ON p.id = d."postId"
    WHERE p."publicationId" IN (${Prisma.join(publicationIds)}) AND d."day" >= ${windowStart(days)}
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.pid, Number(r.v)]));
}

/** Platform-wide daily engagement series for the admin overview, mirroring
 *  src/lib/admin/trends.ts (money) for engagement. Raw, unfiltered totals - the
 *  admin sees everything; moderation/visibility filters are a reader concern. */
export interface EngagementTrends {
  days: string[];
  views: number[];
  likes: number[];
  comments: number[];
  posts: number[]; // posts published that day
}

export async function getEngagementTrends(days = 30): Promise<EngagementTrends> {
  const since = windowStart(days);
  type DV = { d: string; v: string };
  const [views, likes, comments, posts] = await Promise.all([
    prisma.$queryRaw<DV[]>`SELECT to_char("day",'YYYY-MM-DD') d, COALESCE(SUM("count"),0)::text v FROM "PostViewDaily" WHERE "day" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COUNT(*)::text v FROM "PostLike" WHERE value = 1 AND "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"createdAt"),'YYYY-MM-DD') d, COUNT(*)::text v FROM "PostComment" WHERE "createdAt" >= ${since} GROUP BY 1`,
    prisma.$queryRaw<DV[]>`SELECT to_char(date_trunc('day',"publishedAt"),'YYYY-MM-DD') d, COUNT(*)::text v FROM "Post" WHERE status = 'PUBLISHED' AND "publishedAt" >= ${since} GROUP BY 1`,
  ]);
  const axis = dailyAxis(days);
  const series = (rows: DV[]) => fillSeries(axis, rows.map((r) => ({ d: r.d, v: Number(r.v) })));
  return { days: axis, views: series(views), likes: series(likes), comments: series(comments), posts: series(posts) };
}
