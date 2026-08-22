import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { formatAdminDate } from "@/lib/admin-format";
import { getIdentities } from "@/lib/whisper/parties";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { WhisperTabs, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, Money, Num, TableWrap, AdminEmpty, KpiGrid, Kpi } from "@/components/admin/ui";

export const metadata = { title: "Identity · GnomeWhisper" };
export const dynamic = "force-dynamic";

const KIND_TONE = { FIRM: "pos", PLAYER: undefined, MEMO_ARTIFACT: "warn", UNRESOLVED: undefined } as const;

export default async function WhisperIdentityPage() {
  await requireArea("whisper");
  const [id, status] = await Promise.all([getIdentities(150), getWhisperStatus()]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="identity" />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      <KpiGrid cols={4}>
        <Kpi
          label="Counterparty strings"
          value={<Num value={id.names} />}
          sub="what the feed wrote"
        />
        <Kpi
          label="Actual parties"
          value={<Num value={id.parties} />}
          sub={`${id.names - id.parties} collapsed by the grammar`}
        />
        <Kpi label="Resolved to an account" value={<Num value={id.resolved} />} sub="via the player lookup" />
        <Kpi
          label="Eliminated"
          value={<Money amount={id.eliminatedGross} />}
          sub={`${id.eliminatedRows.toLocaleString("en-US")} postings, both sides ours`}
        />
      </KpiGrid>

      {id.rows.length === 0 ? (
        <AdminEmpty>The party grammar has not run yet. The worker builds it every thirty minutes.</AdminEmpty>
      ) : (
        <Section title="Parties">
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Party</th>
                  <th>Kind</th>
                  <th className="num">Spellings</th>
                  <th className="num">Postings</th>
                  <th className="num">Gross</th>
                  <th>Account</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {id.rows.map((p) => (
                  <tr key={p.partyKey}>
                    <td className="max-w-[20rem] truncate">
                      <Link href={`/admin/whisper/explore?form=rank&dim=item&party=${encodeURIComponent(p.partyKey)}`} className="adm-link">
                        {p.display}
                      </Link>
                    </td>
                    <td>
                      <Pill tone={KIND_TONE[p.kind as keyof typeof KIND_TONE]}>{p.kind.toLowerCase()}</Pill>
                    </td>
                    {/* Above one, the feed named this party several ways. That is the
                        number the grammar exists to reduce. */}
                    <td className="num" title={p.names.join(" · ")}>
                      {p.spellings > 1 ? <span className="adm-warn">{p.spellings}</span> : <span className="adm-faint">1</span>}
                    </td>
                    <td className="num adm-dim">
                      <Num value={p.rows} />
                    </td>
                    <td className="num">
                      <Money amount={p.gross} />
                    </td>
                    <td className="adm-dim">
                      {p.resolvedAccountId ? (
                        <span title={p.resolvedAt ? formatAdminDate(p.resolvedAt, "minute") : undefined}>
                          {p.resolvedAccountId}
                        </span>
                      ) : p.resolvedAt ? (
                        // A miss is recorded as a miss. Leaving it blank would make it
                        // indistinguishable from a name nobody has looked up yet.
                        <span className="adm-faint">no account</span>
                      ) : (
                        <span className="adm-faint">not looked up</span>
                      )}
                    </td>
                    <td>{p.eliminated && <Pill>estate</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>
      )}

      <div className="flex flex-wrap items-start gap-2 text-xs adm-faint">
        <Pill>grammar</Pill>
        <span className="max-w-4xl">
          The Treasury feed writes a memo fragment into the counterparty column whenever a transfer was not a plain
          player-to-player send, so one firm appears under every payout id it was ever named through. Four shapes are reduced
          to the party they are about; anything else stays the name the feed wrote. A party the account lookup cannot find is
          marked as a miss rather than left looking unexamined.
        </span>
      </div>
    </div>
  );
}
