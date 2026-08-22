import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getIngestionStream, getUnattributedWithSuggestions, INGEST_KINDS } from "@/lib/admin/deposits";
import { Section, Money, Pill, Pagination, AdminEmpty } from "@/components/admin/ui";
import { formatAdminDate, selectOptions, filterState } from "@/lib/admin-format";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { SweepUnattributedForm, AttributeUnattributedForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";
const BASE = "/admin/deposits";

export default async function DepositsPage({ searchParams }: { searchParams: Promise<{ kind?: string; page?: string }> }) {
  const me = await requireArea("deposits");
  const canWrite = can(me.role, "deposits", "write");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const [stream, unatt] = await Promise.all([getIngestionStream({ kind: sp.kind, page }), getUnattributedWithSuggestions()]);

  return (
    <>
      {unatt.length > 0 && (
        <Section title="Unattributed - needs resolution" right={canWrite ? <SweepUnattributedForm /> : undefined}>
          <p className="adm-faint text-xs mb-2">
            Link-verification micro-deposits that arrived after the challenge expired (e.g. during the Treasury
            outage) land here. Credit each to its owner below - this also completes their link when the match is
            unambiguous. Only use &quot;Sweep -&gt; operating&quot; once nothing here is attributable; sweeping books
            these as firm revenue.
          </p>
          <table className="adm-table">
            <thead>
              <tr>
                <th>Posting</th>
                <th className="num">Amount</th>
                <th>Initiator UUID</th>
                <th>Seen</th>
                <th>Attribute to player</th>
              </tr>
            </thead>
            <tbody>
              {unatt.map((u) => (
                <tr key={u.postingId}>
                  <td className="adm-num adm-faint">{u.postingId}</td>
                  <td className="num"><Money amount={u.amount} /></td>
                  <td className="adm-num adm-faint break-all">{u.initiatorUuid ?? "-"}</td>
                  <td className="adm-num adm-dim">{formatAdminDate(u.createdAt, "date")}</td>
                  <td>
                    {u.ambiguous && (
                      <span className="adm-warn text-[0.7rem] block mb-1">
                        ambiguous - this amount matches challenges from multiple users; enter the right user id
                      </span>
                    )}
                    {canWrite ? (
                      <AttributeUnattributedForm postingId={u.postingId} amount={u.amount} suggestion={u.suggestion} />
                    ) : (
                      <span className="adm-faint text-xs">view only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <Section title="Posting stream" right={<span className="adm-faint text-xs adm-num">{stream.total}</span>}>
        <form method="get" className="mb-3">
          <AutoSubmitSelect
            name="kind"
            defaultValue={sp.kind ?? ""}
            aria-label="Kind"
            options={selectOptions(INGEST_KINDS, "All kinds")}
            className="adm-select"
          />
        </form>
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Posting</th>
                <th>Treasury txn</th>
                <th>Kind</th>
                <th className="num">Amount</th>
                <th>Initiator</th>
                <th>State</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {stream.rows.map((r) => (
                <tr key={r.postingId}>
                  <td className="adm-num adm-faint">{r.postingId}</td>
                  <td className="adm-num adm-faint">{r.txnId ?? "-"}</td>
                  <td className="adm-num text-[0.7rem]">{r.kind}</td>
                  <td className="num">{r.amount ? <Money amount={r.amount} /> : "-"}</td>
                  <td className="adm-num adm-faint truncate max-w-[10rem]">{r.initiatorUuid ?? "-"}</td>
                  <td>{r.kind === "UNATTRIBUTED" ? <Pill tone={r.resolved ? "pos" : "warn"}>{r.resolved ? "resolved" : "parked"}</Pill> : ""}</td>
                  <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(r.createdAt, "minute")}</td>
                </tr>
              ))}
              {stream.rows.length === 0 && <AdminEmpty colSpan={7}>No postings.</AdminEmpty>}
            </tbody>
          </table>
        </div>
        <div className="mt-3">
          <Pagination page={stream.page} totalPages={stream.totalPages} basePath={BASE} sp={filterState(sp, ["kind"])} />
        </div>
      </Section>
    </>
  );
}
