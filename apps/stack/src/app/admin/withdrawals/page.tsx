import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getWithdrawalsPage, WITHDRAWAL_STATUSES } from "@/lib/admin/outflows";
import { Section, Money, Pill, Pagination, statusTone, AdminEmpty } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { RetryWithdrawalsForm } from "@/components/admin/forms";
import { formatAdminDate, selectOptions, filterState } from "@/lib/admin-format";

export const dynamic = "force-dynamic";
const BASE = "/admin/withdrawals";

export default async function WithdrawalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; kind?: string; page?: string }>;
}) {
  const me = await requireArea("withdrawals");
  const canWrite = can(me.role, "withdrawals", "write");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const data = await getWithdrawalsPage({ status: sp.status, kind: sp.kind, page });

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
            options={selectOptions(WITHDRAWAL_STATUSES, "All statuses")}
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
        </form>
        <div className="flex-1" />
        {canWrite && <RetryWithdrawalsForm />}
      </div>

      <div className="overflow-x-auto">
        <table className="adm-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Kind</th>
              <th>Target</th>
              <th className="num">Amount</th>
              <th>Status</th>
              <th>Treasury txn</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((w) => (
              <tr key={`${w.kind}-${w.id}`}>
                <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(w.createdAt, "minute")}</td>
                <td className="adm-faint text-[0.6rem] uppercase">{w.kind}</td>
                <td className="truncate max-w-[14rem]" title={w.targetUuid}>
                  {w.target}
                </td>
                <td className="num"><Money amount={w.amount} /></td>
                <td><Pill tone={statusTone(w.status)}>{w.status}</Pill></td>
                <td className="adm-num adm-faint">{w.dcapiTxnId ?? "-"}</td>
                <td className="adm-neg text-[0.7rem] max-w-[16rem] truncate" title={w.error ?? ""}>{w.error ?? ""}</td>
              </tr>
            ))}
            {data.rows.length === 0 && <AdminEmpty colSpan={7}>No withdrawals.</AdminEmpty>}
          </tbody>
        </table>
      </div>
      <div className="mt-3">
        <Pagination page={data.page} totalPages={data.totalPages} basePath={BASE} sp={filterState(sp, ["status", "kind"])} />
      </div>
    </Section>
  );
}
