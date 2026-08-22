import { requireArea } from "@/lib/auth";
import { formatAdminDate } from "@/lib/admin-format";
import { getCoverage, getUnexplained } from "@/lib/whisper/coverage";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { WhisperTabs, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, Money, Num, TableWrap } from "@/components/admin/ui";

export const metadata = { title: "Coverage · GnomeWhisper" };
export const dynamic = "force-dynamic";

const TONE = { ok: "pos", partial: "warn", stale: "warn", absent: "neg" } as const;

export default async function WhisperCoveragePage() {
  await requireArea("whisper");
  const [sources, unexplained, status] = await Promise.all([getCoverage(), getUnexplained(), getWhisperStatus()]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="coverage" />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      <Section title="Sources">
        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>State</th>
                <th className="num">Rows</th>
                <th className="num">Covered</th>
                <th className="num">Missing</th>
                <th>As of</th>
                <th>What it means</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.key}>
                  <td className="whitespace-nowrap">
                    <div>{s.label}</div>
                    <div className="text-[0.62rem] adm-faint">{s.purpose}</div>
                  </td>
                  <td>
                    <Pill tone={TONE[s.health]}>{s.health}</Pill>
                  </td>
                  <td className="num">
                    <Num value={s.rows} />
                  </td>
                  <td className="num">
                    {s.covered === null ? <span className="adm-faint">n/a</span> : <Num value={s.covered} />}
                    {s.expected !== null && <span className="adm-faint"> / {s.expected.toLocaleString("en-US")}</span>}
                  </td>
                  <td className="num">
                    {s.missing === null ? (
                      <span className="adm-faint">n/a</span>
                    ) : s.missing === 0 ? (
                      <span className="adm-pos">0</span>
                    ) : (
                      <span className="adm-warn">
                        <Num value={s.missing} />
                      </span>
                    )}
                  </td>
                  {/* Each source carries its OWN as-of. A single page-level timestamp
                      would imply the slowest feed's staleness applies to all of them,
                      or worse, that the fastest feed's freshness does. */}
                  <td className="adm-dim whitespace-nowrap">
                    {s.asOf ? formatAdminDate(s.asOf, "minute") : <span className="adm-faint">never</span>}
                  </td>
                  <td className="max-w-[30rem] text-xs adm-dim">{s.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Section>

      {unexplained.rows > 0 && (
        <Section title="Unexplained" bare>
          <div className="adm-card p-3 text-sm">
            <span className="adm-warn">{unexplained.rows.toLocaleString("en-US")} ChestShop postings</span>{" "}
            <span className="adm-faint">carrying</span> <Money amount={unexplained.gross} />{" "}
            <span className="adm-faint">
              gross have a memo the grammar does not recognise, so their side is unknown and they sit in neither trade book.
            </span>
          </div>
        </Section>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs adm-faint">
        <Pill>anti-join</Pill>
        <span>
          Missing counts compare what a feed should hold against what it does, rather than reporting a status the feed sets
          for itself. A blank cell elsewhere in the area means one of these gaps, never a zero.
        </span>
      </div>
    </div>
  );
}
