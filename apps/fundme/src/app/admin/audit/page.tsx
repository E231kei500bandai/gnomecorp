import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { getAuditPage, EXPORT_TYPES, type AuditSort, type SortDir, type AuditFilters } from "@/lib/reports";
import { Section, Pagination, SortTh } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

const BASE = "/admin/audit";

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; sort?: string; dir?: string; from?: string; to?: string; actorId?: string; action?: string; targetType?: string; targetId?: string }>;
}) {
  await requireArea("audit");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const filters: AuditFilters = {
    from: sp.from,
    to: sp.to,
    actorId: sp.actorId,
    action: sp.action,
    targetType: sp.targetType,
    targetId: sp.targetId,
  };
  const audit = await getAuditPage({ page, sort: sp.sort as AuditSort | undefined, dir: sp.dir as SortDir | undefined, filters });

  // Preserve active filters + sort across sort/pagination links.
  const filterEntries = Object.entries(filters).filter(([, v]) => v?.trim());
  const sortSp: Record<string, string | undefined> = { sort: audit.sort, dir: audit.dir, ...Object.fromEntries(filterEntries) };
  const exportQs = new URLSearchParams(filterEntries as [string, string][]).toString();
  const hasFilters = filterEntries.length > 0;

  return (
    <>
      <Section title="Exports (CSV)">
        <div className="flex flex-wrap gap-2">
          {EXPORT_TYPES.map((t) => (
            <a key={t} href={t === "audit" && exportQs ? `${BASE}/export/${t}?${exportQs}` : `${BASE}/export/${t}`} className="adm-btn">
              {t}.csv
            </a>
          ))}
        </div>
        <p className="adm-faint text-[0.66rem] mt-1.5">The audit.csv export honors the filters below and is complete (no row cap) - pull an exact investigation window.</p>
      </Section>

      <Section title="Audit log" right={<span className="adm-faint text-xs adm-num">{audit.total} events</span>}>
        <form method="get" className="flex flex-wrap items-end gap-2 mb-3">
          <label className="text-[0.62rem] adm-faint">
            From
            <input type="date" name="from" defaultValue={sp.from ?? ""} className="adm-input block" />
          </label>
          <label className="text-[0.62rem] adm-faint">
            To
            <input type="date" name="to" defaultValue={sp.to ?? ""} className="adm-input block" />
          </label>
          <input name="action" defaultValue={sp.action ?? ""} placeholder="action" className="adm-input" autoComplete="off" />
          <input name="actorId" defaultValue={sp.actorId ?? ""} placeholder="actor id" className="adm-input" autoComplete="off" />
          <input name="targetType" defaultValue={sp.targetType ?? ""} placeholder="target type" className="adm-input w-28" autoComplete="off" />
          <input name="targetId" defaultValue={sp.targetId ?? ""} placeholder="target id" className="adm-input" autoComplete="off" />
          <button type="submit" className="adm-btn">Filter</button>
          {hasFilters && (
            <Link href={BASE} className="adm-btn">Reset</Link>
          )}
        </form>

        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Time" col="time" sp={sortSp} basePath={BASE} />
                <SortTh label="Actor" col="actor" sp={sortSp} basePath={BASE} />
                <SortTh label="Action" col="action" sp={sortSp} basePath={BASE} />
                <th>Target</th>
                <th>Data</th>
              </tr>
            </thead>
            <tbody>
              {audit.rows.map((a) => (
                <tr key={a.id}>
                  <td className="adm-num adm-dim whitespace-nowrap">{new Date(a.createdAt).toISOString().replace("T", " ").slice(0, 19)}</td>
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
              {audit.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="adm-dim text-center py-3">No matching events.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3">
          <Pagination page={audit.page} totalPages={audit.totalPages} basePath={BASE} sp={sortSp} />
        </div>
      </Section>
    </>
  );
}
