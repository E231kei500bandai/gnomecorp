import Link from "next/link";
import { clsx } from "clsx";
import { requireArea } from "@/lib/auth";
import { formatAdminDate } from "@/lib/admin-format";
import { getFindings, getFindingCounts, QUESTIONS, type FindingRow, type FindingState } from "@/lib/whisper/findings";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { WhisperTabs, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, Money, Num, TableWrap, AdminEmpty, KpiGrid, Kpi } from "@/components/admin/ui";
import { ackFinding, snoozeFinding, reopenFinding } from "./actions";

export const metadata = { title: "Findings · GnomeWhisper" };
export const dynamic = "force-dynamic";

const BASE = "/admin/whisper/findings";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATES: { key: FindingState; label: string }[] = [
  { key: "OPEN", label: "Open" },
  { key: "BACKLOG", label: "Backlog" },
  { key: "CLEARED", label: "Cleared" },
];

const SEVERITY_TONE = { INTEGRITY: "neg", DECISION: "warn", COMMERCE: undefined } as const;

export default async function WhisperFindingsPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireArea("whisper");
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;

  const state = (STATES.find((s) => s.key === sp.state)?.key ?? "OPEN") as FindingState;
  const [rows, counts, status] = await Promise.all([getFindings(state), getFindingCounts(), getWhisperStatus()]);

  const byQuestion = new Map<string, FindingRow[]>();
  for (const r of rows) byQuestion.set(r.question, [...(byQuestion.get(r.question) ?? []), r]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="findings" />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      <KpiGrid cols={4}>
        <Kpi
          label="Open"
          value={<Num value={counts.OPEN} />}
          sub={counts.integrityOpen > 0 ? `${counts.integrityOpen} integrity` : "nothing on integrity"}
          tone={counts.integrityOpen > 0 ? "neg" : counts.OPEN > 0 ? "warn" : undefined}
        />
        <Kpi label="Backlog" value={<Num value={counts.BACKLOG} />} sub="standing, not new" />
        <Kpi label="Cleared" value={<Num value={counts.CLEARED} />} sub="the detector stopped producing them" />
        <Kpi label="Questions asked" value={<Num value={Object.keys(QUESTIONS).length} />} sub="every fifteen minutes" />
      </KpiGrid>

      <div className="flex flex-wrap items-center gap-1">
        {STATES.map((s) => (
          <Link
            key={s.key}
            href={`${BASE}?state=${s.key}`}
            className={clsx("adm-btn", state === s.key && "pointer-events-none font-semibold text-[color:var(--adm-text)]")}
          >
            {s.label} ({counts[s.key]})
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <AdminEmpty>
          {state === "OPEN"
            ? "Nothing open. Standing findings live in the backlog until their evidence moves."
            : "Nothing here."}
        </AdminEmpty>
      ) : (
        // Grouped by the QUESTION each answers, so the page reads as a set of standing
        // questions with current answers rather than as a list of alerts.
        [...byQuestion.entries()].map(([question, group]) => (
          <Section key={question} title={question}>
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Finding</th>
                    <th>Subject</th>
                    <th className="num">At stake</th>
                    <th>Evidence</th>
                    <th>Since</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {group.map((f) => (
                    <tr key={f.id}>
                      <td className="whitespace-nowrap">
                        <Pill tone={SEVERITY_TONE[f.severity]}>{f.severity.toLowerCase()}</Pill>{" "}
                        <span className="text-xs">{f.kind}</span>
                      </td>
                      <td className="max-w-[14rem] truncate">
                        <SubjectLink row={f} />
                      </td>
                      <td className="num">
                        {f.weight === "0.00" ? <span className="adm-faint">.</span> : <Money amount={f.weight} />}
                      </td>
                      <td className="max-w-[28rem] text-xs adm-dim">{describe(f.evidence)}</td>
                      <td className="whitespace-nowrap adm-dim">{formatAdminDate(f.firstSeenAt, "date")}</td>
                      <td className="whitespace-nowrap">
                        {f.ackAt ? (
                          <form action={reopenFinding} className="flex items-center gap-1">
                            <input type="hidden" name="key" value={f.key} />
                            <Pill tone={f.ackHolds ? undefined : "warn"}>
                              {f.ackHolds ? "acknowledged" : "evidence moved"}
                            </Pill>
                            <button type="submit" className="adm-btn">
                              Reopen
                            </button>
                          </form>
                        ) : (
                          <div className="flex items-center gap-1">
                            <form action={ackFinding} className="flex items-center gap-1">
                              <input type="hidden" name="key" value={f.key} />
                              <input name="note" placeholder="why" className="adm-input w-28" />
                              <button type="submit" className="adm-btn">
                                Acknowledge
                              </button>
                            </form>
                            <form action={snoozeFinding}>
                              <input type="hidden" name="key" value={f.key} />
                              <input type="hidden" name="days" value="7" />
                              <button type="submit" className="adm-btn">
                                7d
                              </button>
                            </form>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Section>
        ))
      )}

      <div className="flex flex-wrap items-start gap-2 text-xs adm-faint">
        <Pill>evidence, not time</Pill>
        <span className="max-w-4xl">
          Acknowledging pins the evidence as it stands. The finding returns when that evidence changes by more than the
          detector&apos;s own threshold, so a position acknowledged as fine stays quiet until it actually moves. A snooze is
          the other thing: it says not now, and it expires. Every integrity finding is folded in whatever the money at stake,
          because a broken tie matters at any size.
        </span>
      </div>
    </div>
  );
}

function SubjectLink({ row }: { row: FindingRow }) {
  if (row.subjectType === "item") {
    return (
      <Link href={`/admin/whisper/trade/${encodeURIComponent(row.subjectKey)}`} className="adm-link">
        {row.subjectKey}
      </Link>
    );
  }
  if (row.subjectType === "account") {
    return (
      <Link href={`/admin/whisper/txns?account=${encodeURIComponent(row.subjectKey)}`} className="adm-link">
        account {row.subjectKey}
      </Link>
    );
  }
  return <span>{row.subjectKey}</span>;
}

/** The evidence blob, flattened to a readable line. Deliberately the stored object and
 *  not a re-derivation: what the reader sees is what the acknowledgement pins. */
function describe(evidence: Record<string, unknown>): string {
  return Object.entries(evidence)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k} ${Array.isArray(v) ? v.slice(0, 4).join(", ") : String(v)}`)
    .join(" · ");
}
