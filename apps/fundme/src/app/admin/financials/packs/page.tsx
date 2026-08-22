import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { listReportPacks } from "@/lib/report-packs";
import { availableMonths } from "@/lib/financials";
import { generatePackAction } from "@/lib/actions/report-packs";
import { Section, Pill } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

export default async function ReportPacksPage() {
  const me = await requireArea("financials");
  const canGenerate = isSiteAdmin(me.role);
  const [packs, months] = await Promise.all([listReportPacks(), availableMonths()]);

  return (
    <>
      <Section
        title="Report packs"
        right={
          <Link href="/admin/financials" className="adm-link text-xs">
            ← Financials
          </Link>
        }
      >
        <p className="adm-faint text-[0.7rem] max-w-3xl leading-relaxed">
          A pack freezes the full statement set (balance sheet, activities, cash flows, trial balance, the month-end
          reconciliation snapshot, and the complete general ledger) with a SHA-256 content hash, so the exact figures
          filed are retained and tamper-evident. Statements also recompute on demand from the append-only ledger; for a
          closed period a recompute reproduces the same hash.
        </p>
        {canGenerate ? (
          <form action={generatePackAction} className="mt-3 flex flex-wrap items-center gap-2">
            <select name="period" defaultValue="all" className="adm-select" aria-label="Pack period">
              <option value="all">Initial (inception → now)</option>
              {months.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            <button type="submit" className="adm-btn">
              Generate &amp; freeze
            </button>
          </form>
        ) : (
          <p className="mt-2 text-[0.7rem] adm-dim">View only. Generating a pack requires an operational admin.</p>
        )}
      </Section>

      <Section title="Frozen packs" right={<span className="adm-faint text-xs adm-num">{packs.length}</span>}>
        {packs.length === 0 ? (
          <p className="text-xs adm-dim">No packs yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Kind</th>
                  <th>Generated</th>
                  <th>Content hash (SHA-256)</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {packs.map((p) => (
                  <tr key={p.id}>
                    <td>{p.label}</td>
                    <td>
                      <Pill tone={p.kind === "initial" ? "pos" : "neutral"}>{p.kind}</Pill>
                    </td>
                    <td className="adm-num adm-dim whitespace-nowrap">{p.createdAt.replace("T", " ").slice(0, 19)}</td>
                    <td className="adm-num adm-faint text-[0.68rem]" title={p.contentHash}>
                      {p.contentHash.slice(0, 16)}...
                    </td>
                    <td className="whitespace-nowrap">
                      <a href={`/admin/financials/packs/${p.id}/pdf`} target="_blank" rel="noreferrer" className="adm-link text-xs">
                        PDF
                      </a>
                      <a href={`/admin/financials/packs/${p.id}/download`} className="adm-link text-xs ml-2">
                        JSON
                      </a>
                    </td>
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
