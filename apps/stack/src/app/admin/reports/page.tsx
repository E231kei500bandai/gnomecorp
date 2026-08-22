import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { Section, Pill, statusTone, AdminEmpty } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { ResolveReportForm } from "@/components/admin/report-forms";
import { displayNameOf } from "@/lib/name-style";
import { formatAdminDate } from "@/lib/admin-format";

export const dynamic = "force-dynamic";

const STATUSES = ["OPEN", "RESOLVED", "DISMISSED"] as const;
type ReportStatusFilter = (typeof STATUSES)[number];

/** The moderation queue behind the report buttons. Reactive only. */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const me = await requireArea("reports");
  const canWrite = can(me.role, "reports", "write");
  const sp = await searchParams;
  const status: ReportStatusFilter = (STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as ReportStatusFilter) : "OPEN";

  const reports = await prisma.report.findMany({
    where: { status },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      targetType: true,
      targetId: true,
      reason: true,
      status: true,
      resolution: true,
      resolvedAt: true,
      createdAt: true,
      reporter: { select: { displayName: true, name: true, minecraftLink: { select: { playerName: true } } } },
    },
  });

  // Resolve targets in three batched lookups (a target may have been deleted since).
  const postIds = reports.filter((r) => r.targetType === "POST").map((r) => r.targetId);
  const pubIds = reports.filter((r) => r.targetType === "PUBLICATION").map((r) => r.targetId);
  const commentIds = reports.filter((r) => r.targetType === "COMMENT").map((r) => r.targetId);
  const [posts, pubs, comments] = await Promise.all([
    postIds.length
      ? prisma.post.findMany({ where: { id: { in: postIds } }, select: { id: true, title: true, slug: true, publication: { select: { slug: true } } } })
      : Promise.resolve([]),
    pubIds.length
      ? prisma.publication.findMany({ where: { id: { in: pubIds } }, select: { id: true, title: true, slug: true } })
      : Promise.resolve([]),
    commentIds.length
      ? prisma.postComment.findMany({
          where: { id: { in: commentIds } },
          select: { id: true, body: true, post: { select: { title: true, slug: true, publication: { select: { slug: true } } } } },
        })
      : Promise.resolve([]),
  ]);
  const postById = new Map(posts.map((p) => [p.id, p]));
  const pubById = new Map(pubs.map((p) => [p.id, p]));
  const commentById = new Map(comments.map((c) => [c.id, c]));

  function target(r: (typeof reports)[number]): { label: string; href: string | null; extra?: string } {
    if (r.targetType === "POST") {
      const p = postById.get(r.targetId);
      return p ? { label: `Post: ${p.title}`, href: `/p/${p.publication.slug}/${p.slug}` } : { label: "Post (deleted)", href: null };
    }
    if (r.targetType === "PUBLICATION") {
      const p = pubById.get(r.targetId);
      return p ? { label: `Publication: ${p.title}`, href: `/p/${p.slug}` } : { label: "Publication (deleted)", href: null };
    }
    const c = commentById.get(r.targetId);
    return c
      ? { label: `Comment on: ${c.post.title}`, href: `/p/${c.post.publication.slug}/${c.post.slug}`, extra: c.body.slice(0, 140) }
      : { label: "Comment (deleted)", href: null };
  }

  return (
    <Section
      title="Reports"
      right={
        <form method="get">
          <AutoSubmitSelect
            name="status"
            defaultValue={status}
            aria-label="Status"
            options={STATUSES.map((s) => ({ value: s, label: s.toLowerCase() }))}
            className="adm-select"
          />
        </form>
      }
    >
      {reports.length === 0 ? (
        <AdminEmpty>No {status.toLowerCase()} reports.</AdminEmpty>
      ) : (
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Filed</th>
                <th>Reporter</th>
                <th>Target</th>
                <th>Reason</th>
                <th>{status === "OPEN" ? "Action" : "Outcome"}</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => {
                const t = target(r);
                return (
                  <tr key={r.id}>
                    <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(r.createdAt, "date")}</td>
                    <td className="adm-faint">{displayNameOf(r.reporter)}</td>
                    <td>
                      {t.href ? (
                        <Link href={t.href} className="adm-link" target="_blank">
                          {t.label}
                        </Link>
                      ) : (
                        <span className="adm-faint">{t.label}</span>
                      )}
                      {t.extra && <div className="adm-faint text-xs mt-0.5">&quot;{t.extra}&quot;</div>}
                    </td>
                    <td className="max-w-md">
                      <div className="text-xs whitespace-pre-wrap break-words">{r.reason}</div>
                    </td>
                    <td>
                      {r.status === "OPEN" ? (
                        canWrite ? (
                          <ResolveReportForm reportId={r.id} />
                        ) : (
                          <span className="adm-faint text-xs">view only</span>
                        )
                      ) : (
                        <div className="text-xs">
                          <Pill tone={statusTone(r.status)}>{r.status.toLowerCase()}</Pill>
                          {r.resolution && <div className="adm-faint mt-0.5">{r.resolution}</div>}
                          {r.resolvedAt && <div className="adm-dim adm-num">{formatAdminDate(r.resolvedAt, "date")}</div>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
