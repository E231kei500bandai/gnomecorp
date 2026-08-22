import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getWithdrawalsPage, WITHDRAWAL_STATUSES, type WithdrawalSort, type SortDir } from "@/lib/admin-analytics";
import { Section, Money, Pill, Pagination, SortTh } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { RetryWithdrawalsForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";
const BASE = "/admin/withdrawals";

function tone(status: string) {
  if (status === "SENT") return "pos" as const;
  if (status === "FAILED") return "neg" as const;
  if (status === "NEEDS_RECONCILE") return "neg" as const;
  return "warn" as const;
}

export default async function WithdrawalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; kind?: string; page?: string; sort?: string; dir?: string }>;
}) {
  const me = await requireArea("withdrawals");
  const canWrite = can(me.role, "withdrawals", "write");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const data = await getWithdrawalsPage({
    status: sp.status,
    kind: sp.kind,
    page,
    sort: sp.sort as WithdrawalSort | undefined,
    dir: sp.dir as SortDir | undefined,
  });
  const sortSp = { status: sp.status, kind: sp.kind, sort: data.sort, dir: data.dir };

  return (
    <Section
      title="Withdrawals"
      right={<span className="adm-faint text-xs adm-num">{data.total}</span>}
    >
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <form method="get" className="flex flex-wrap gap-2">
          <AutoSubmitSelect
            name="status"
            defaultValue={sp.status ?? ""}
            aria-label="Status"
            options={[{ value: "", label: "All statuses" }, ...WITHDRAWAL_STATUSES.map((s) => ({ value: s, label: s }))]}
            className="adm-select"
          />
          <AutoSubmitSelect
            name="kind"
            defaultValue={sp.kind ?? ""}
            aria-label="Kind"
            options={[
              { value: "", label: "Player + firm" },
              { value: "player", label: "Player only" },
              { value: "firm", label: "Firm only" },
            ]}
            className="adm-select"
          />
          <input type="hidden" name="sort" value={data.sort} />
          <input type="hidden" name="dir" value={data.dir} />
        </form>
        <div className="flex-1" />
        {canWrite && <RetryWithdrawalsForm />}
      </div>

      <div className="overflow-x-auto">
        <table className="adm-table">
          <thead>
            <tr>
              <SortTh label="Time" col="time" sp={sortSp} basePath={BASE} />
              <th>Kind</th>
              <th>Target</th>
              <SortTh label="Amount" col="amount" sp={sortSp} basePath={BASE} numeric />
              <SortTh label="Status" col="status" sp={sortSp} basePath={BASE} />
              <th>Treasury txn</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((w) => (
              <tr key={`${w.kind}-${w.id}`}>
                <td className="adm-num adm-dim whitespace-nowrap">{w.createdAt.replace("T", " ").slice(0, 16)}</td>
                <td className="adm-faint text-[0.6rem] uppercase">{w.kind}</td>
                <td className="truncate max-w-[14rem]" title={w.targetUuid}>
                  {w.target}
                </td>
                <td className="num"><Money amount={w.amount} /></td>
                <td><Pill tone={tone(w.status)}>{w.status}</Pill></td>
                <td className="adm-num adm-faint">{w.dcapiTxnId ?? "-"}</td>
                <td className="adm-neg text-[0.7rem] max-w-[16rem] truncate" title={w.error ?? ""}>{w.error ?? ""}</td>
              </tr>
            ))}
            {data.rows.length === 0 && (
              <tr>
                <td colSpan={7} className="adm-dim text-center py-3">No withdrawals.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="mt-3">
        <Pagination page={data.page} totalPages={data.totalPages} basePath={BASE} sp={sortSp} />
      </div>
    </Section>
  );
}
