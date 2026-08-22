import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getReportQueue, REPORT_STATUSES } from "@/lib/content-reports";
import { Section, Pill } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { ResolveReportForm } from "@/components/admin/report-forms";

export const dynamic = "force-dynamic";

export default async function AdminReportsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const me = await requireArea("reports");
  const canWrite = can(me.role, "reports", "write");
  const sp = await searchParams;
  const status = REPORT_STATUSES.includes(sp.status ?? "") ? (sp.status as string) : "OPEN";
  const reports = await getReportQueue(status);

  return (
    <Section
      title="Content reports"
      right={
        <form method="get">
          <AutoSubmitSelect
            name="status"
            defaultValue={status}
            aria-label="Status"
            options={REPORT_STATUSES.map((s) => ({ value: s, label: s.toLowerCase() }))}
            className="adm-select"
          />
        </form>
      }
    >
      {reports.length === 0 ? (
        <p className="text-xs adm-dim">No {status.toLowerCase()} reports.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Reported</th>
                <th>Reason</th>
                <th>By</th>
                <th>When</th>
                {canWrite && status === "OPEN" && <th>Action</th>}
                {status !== "OPEN" && <th>Outcome</th>}
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="adm-faint text-[0.6rem] uppercase">{r.targetType}</span>
                    <div className="truncate max-w-[14rem]">
                      {r.targetHref ? (
                        <Link href={r.targetHref} className="adm-link">
                          {r.targetLabel}
                        </Link>
                      ) : (
                        r.targetLabel
                      )}
                    </div>
                  </td>
                  <td className="max-w-[22rem]">
                    <p className="whitespace-pre-wrap break-words text-xs">{r.reason}</p>
                  </td>
                  <td className="truncate max-w-[8rem]">{r.reporterName}</td>
                  <td className="adm-num adm-dim whitespace-nowrap">{r.createdAt.replace("T", " ").slice(0, 16)}</td>
                  {canWrite && status === "OPEN" && (
                    <td>
                      <ResolveReportForm reportId={r.id} />
                    </td>
                  )}
                  {status !== "OPEN" && (
                    <td>
                      <Pill tone={r.status === "RESOLVED" ? "pos" : "neutral"}>{r.status.toLowerCase()}</Pill>
                      {r.resolution && <p className="adm-faint text-[0.65rem] mt-0.5 max-w-[14rem] truncate">{r.resolution}</p>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
