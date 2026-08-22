import Link from "next/link";
import { notFound } from "next/navigation";
import { requireArea } from "@/lib/auth";
import { getPublicationModerationRecord } from "@/lib/admin/publications";
import { Section, Pill, Kpi, KpiGrid, statusTone, AdminEmpty } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";
import { McHead } from "@/components/mc-head";

export const dynamic = "force-dynamic";

export default async function AdminPublicationRecordPage({ params }: { params: Promise<{ id: string }> }) {
  await requireArea("publications");
  const { id } = await params;
  const rec = await getPublicationModerationRecord(id);
  if (!rec) notFound();

  return (
    <>
      <Section
        title={rec.title}
        right={
          <Link href={`/p/${rec.slug}`} className="adm-link text-xs">
            /p/{rec.slug}
          </Link>
        }
      >
        <KpiGrid cols={4}>
          <Kpi
            label="Owner"
            value={
              <span className="flex items-center gap-1.5 text-sm">
                <McHead uuid={rec.ownerUuid} name={rec.ownerName} size={16} />
                {rec.ownerName}
              </span>
            }
          />
          <Kpi label="Status" value={<span className="text-sm">{rec.status.replace("_", " ").toLowerCase()}</span>} />
          <Kpi label="Created (UTC)" value={<span className="text-sm">{formatAdminDate(rec.createdAt, "date")}</span>} />
          <Kpi
            label="Publication-level AI designation (UTC)"
            value={<span className="text-sm">{rec.aiFlaggedAt ? formatAdminDate(rec.aiFlaggedAt, "datetime") : "none"}</span>}
            tone={rec.aiFlaggedAt ? "neg" : undefined}
          />
        </KpiGrid>
      </Section>

      <Section title="Articles" right={<span className="adm-faint text-xs">{rec.posts.length}</span>}>
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Article</th>
                <th>Published (UTC)</th>
                <th>Status</th>
                <th>Article-level AI designation (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {rec.posts.length === 0 && <AdminEmpty colSpan={4}>No articles.</AdminEmpty>}
              {rec.posts.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/p/${rec.slug}/${p.slug}`} className="adm-link">
                      {p.title}
                    </Link>
                  </td>
                  <td className="adm-num adm-dim whitespace-nowrap">{p.publishedAt ? formatAdminDate(p.publishedAt, "minute") : "-"}</td>
                  <td>
                    <Pill tone={statusTone(p.status)}>{p.status.replace("_", " ").toLowerCase()}</Pill>
                  </td>
                  <td>
                    {p.aiFlaggedAt ? (
                      <span className="adm-neg adm-num whitespace-nowrap">{formatAdminDate(p.aiFlaggedAt, "datetime")}</span>
                    ) : (
                      <span className="adm-faint">none</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Moderation audit trail" right={<span className="adm-faint text-xs">{rec.audit.length}</span>}>
        {rec.audit.length === 0 ? (
          <AdminEmpty>No moderation actions recorded.</AdminEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                </tr>
              </thead>
              <tbody>
                {rec.audit.map((a) => (
                  <tr key={a.id}>
                    <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(a.createdAt, "datetime")}</td>
                    <td className="whitespace-nowrap">{a.actorName}</td>
                    <td className="adm-num">{a.action}</td>
                    <td className="adm-faint">{a.targetLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
