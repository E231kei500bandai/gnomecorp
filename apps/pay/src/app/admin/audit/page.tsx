import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { formatAdminDate, selectOptions } from "@/lib/admin-format";
import { Section, Pagination, SortTh, TableWrap, AutoSubmitSelect } from "@/components/admin/ui";
import { getAuditPage, distinctAuditActions, type AuditSort, type SortDir, type AuditFilters } from "./audit-data";

export const metadata = { title: "Audit · GnomeBeacon" };
export const dynamic = "force-dynamic";

const BASE = "/admin/audit";

/** Filter options: each dot namespace once (prefix match) plus every distinct action. */
function actionOptions(actions: string[]): string[] {
  const namespaces = [...new Set(actions.filter((a) => a.includes(".")).map((a) => a.slice(0, a.indexOf(".") + 1)))];
  return [...namespaces, ...actions].sort();
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; sort?: string; dir?: string; from?: string; to?: string; actor?: string; action?: string }>;
}) {
  await requireArea("audit");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const filters: AuditFilters = { from: sp.from, to: sp.to, actor: sp.actor, action: sp.action };

  const [audit, actions] = await Promise.all([
    getAuditPage({ page, sort: sp.sort as AuditSort | undefined, dir: sp.dir as SortDir | undefined, filters }),
    distinctAuditActions(),
  ]);

  const filterEntries = Object.entries(filters).filter(([, v]) => v?.trim());
  const sortSp: Record<string, string | undefined> = { sort: audit.sort, dir: audit.dir, ...Object.fromEntries(filterEntries) };
  const exportQs = new URLSearchParams(filterEntries as [string, string][]).toString();
  const hasFilters = filterEntries.length > 0;

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Audit log"
        action={
          <div className="flex items-center gap-3">
            <span className="adm-faint text-xs adm-num">{audit.total} events</span>
            <a href={exportQs ? `${BASE}/export?${exportQs}` : `${BASE}/export`} className="adm-btn">
              Export CSV
            </a>
          </div>
        }
      >
        <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
          <label className="text-[0.62rem] adm-faint">
            From
            <input type="date" name="from" defaultValue={sp.from ?? ""} className="adm-input block" />
          </label>
          <label className="text-[0.62rem] adm-faint">
            To
            <input type="date" name="to" defaultValue={sp.to ?? ""} className="adm-input block" />
          </label>
          <AutoSubmitSelect
            name="action"
            defaultValue={sp.action ?? ""}
            options={selectOptions(actionOptions(actions), "all actions", (v) => (v.endsWith(".") ? `${v}*` : v))}
            aria-label="Action"
          />
          <input name="actor" defaultValue={sp.actor ?? ""} placeholder="actor id" className="adm-input" autoComplete="off" />
          <button type="submit" className="adm-btn">
            Filter
          </button>
          {hasFilters && (
            <Link href={BASE} className="adm-btn">
              Reset
            </Link>
          )}
        </form>

        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Time" col="time" sp={sortSp} basePath={BASE} />
                <SortTh label="Actor" col="actor" sp={sortSp} basePath={BASE} />
                <SortTh label="Action" col="action" sp={sortSp} basePath={BASE} />
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {audit.rows.map((a) => (
                <tr key={a.id}>
                  <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(a.at, "datetime")}</td>
                  <td className="adm-num adm-dim whitespace-nowrap" title={a.actor ?? ""}>
                    {a.actor ? (a.actor.length > 12 ? a.actor.slice(0, 8) : a.actor) : "-"}
                  </td>
                  <td className="adm-num">{a.action}</td>
                  <td className="adm-faint adm-num max-w-[28rem] truncate text-[0.7rem]" title={a.detail != null ? JSON.stringify(a.detail) : ""}>
                    {a.detail != null ? JSON.stringify(a.detail) : ""}
                  </td>
                </tr>
              ))}
              {audit.rows.length === 0 && (
                <tr>
                  <td colSpan={4} className="adm-dim py-3 text-center">
                    No matching events.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableWrap>
        <div className="mt-3">
          <Pagination page={audit.page} totalPages={audit.totalPages} basePath={BASE} sp={sortSp} />
        </div>
      </Section>
    </div>
  );
}
