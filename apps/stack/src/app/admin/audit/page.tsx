import { requireArea } from "@/lib/auth";
import { getAuditPage, EXPORT_TYPES } from "@/lib/reports";
import { Section, Pagination } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";

export const dynamic = "force-dynamic";

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireArea("audit");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const audit = await getAuditPage(page);

  return (
    <>
      <Section title="Exports (CSV)">
        <div className="flex flex-wrap gap-2">
          {EXPORT_TYPES.map((t) => (
            <a key={t} href={`/admin/audit/export/${t}`} className="adm-btn">
              {t}.csv
            </a>
          ))}
        </div>
      </Section>

      <Section title="Audit log" right={<span className="adm-faint text-xs adm-num">{audit.total} events</span>}>
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Target</th>
                <th>Data</th>
              </tr>
            </thead>
            <tbody>
              {audit.rows.map((a) => (
                <tr key={a.id}>
                  <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(a.createdAt, "datetime")}</td>
                  <td className="adm-dim whitespace-nowrap">
                    {a.actorType}
                    {a.actorId ? <span className="adm-num adm-faint"> {a.actorId.slice(0, 8)}</span> : ""}
                  </td>
                  <td className="adm-num">{a.action}</td>
                  <td className="adm-faint whitespace-nowrap">{a.targetType ? `${a.targetType} ${a.targetId ?? ""}` : "-"}</td>
                  <td className="adm-faint text-[0.7rem] max-w-[24rem] truncate adm-num" title={a.data ? JSON.stringify(a.data) : ""}>
                    {a.data ? JSON.stringify(a.data) : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3">
          <Pagination page={audit.page} totalPages={audit.totalPages} basePath="/admin/audit" />
        </div>
      </Section>
    </>
  );
}
