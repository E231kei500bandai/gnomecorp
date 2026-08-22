import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getIngestionStream, getUnattributedWithSuggestions, INGEST_KINDS, type IngestSort, type SortDir } from "@/lib/admin-analytics";
import { Section, Money, Pill, Pagination, SortTh } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { SweepUnattributedForm, AttributeUnattributedForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";
const BASE = "/admin/deposits";

export default async function DepositsPage({ searchParams }: { searchParams: Promise<{ kind?: string; page?: string; sort?: string; dir?: string }> }) {
  const me = await requireArea("deposits");
  const canWrite = can(me.role, "deposits", "write");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const [stream, unatt] = await Promise.all([
    getIngestionStream({ kind: sp.kind, page, sort: sp.sort as IngestSort | undefined, dir: sp.dir as SortDir | undefined }),
    getUnattributedWithSuggestions(),
  ]);
  const sortSp = { kind: sp.kind, sort: stream.sort, dir: stream.dir };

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
                  <td className="adm-num adm-dim">{u.createdAt.slice(0, 10)}</td>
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
            options={[{ value: "", label: "All kinds" }, ...INGEST_KINDS.map((k) => ({ value: k, label: k }))]}
            className="adm-select"
          />
          <input type="hidden" name="sort" value={stream.sort} />
          <input type="hidden" name="dir" value={stream.dir} />
        </form>
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Posting" col="posting" sp={sortSp} basePath={BASE} />
                <th>Treasury txn</th>
                <th>Kind</th>
                <SortTh label="Amount" col="amount" sp={sortSp} basePath={BASE} numeric />
                <th>Initiator</th>
                <th>State</th>
                <SortTh label="Time" col="time" sp={sortSp} basePath={BASE} />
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
                  <td className="adm-num adm-dim whitespace-nowrap">{r.createdAt.replace("T", " ").slice(0, 16)}</td>
                </tr>
              ))}
              {stream.rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="adm-dim text-center py-3">No postings.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3">
          <Pagination page={stream.page} totalPages={stream.totalPages} basePath={BASE} sp={sortSp} />
        </div>
      </Section>
    </>
  );
}
