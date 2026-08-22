import { requireArea } from "@/lib/auth";
import { formatAdminDate } from "@/lib/admin-format";
import { CLASS_VERSION } from "@/lib/whisper/classify";
import { whisperClassify } from "@/lib/whisper/classify-job";
import {
  MEASURE_VERSION,
  getClassEvents,
  getClassVersions,
  getOverrides,
  getRuleResiduals,
  getSnapshotDrift,
} from "@/lib/whisper/restate";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { WhisperTabs, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, Money, Delta, Num, TableWrap, AdminEmpty, KpiGrid, Kpi } from "@/components/admin/ui";

export const metadata = { title: "Rules · GnomeWhisper" };
export const dynamic = "force-dynamic";

export default async function WhisperRulesPage() {
  await requireArea("whisper");

  // The dry run is the same code path as the applied one, in read-only mode. A second
  // implementation would drift from the one that actually writes, which is exactly how
  // two opening-balance imports from the same day ended up in different classes.
  const [dry, versions, events, residuals, overrides, drift, status] = await Promise.all([
    whisperClassify({ dryRun: true }),
    getClassVersions(),
    getClassEvents(60),
    getRuleResiduals(),
    getOverrides(),
    getSnapshotDrift(),
    getWhisperStatus(),
  ]);

  const pending = "skipped" in dry ? 0 : dry.remaining;
  const wouldChange = "skipped" in dry ? 0 : dry.changed;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="rules" />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      <KpiGrid cols={4}>
        <Kpi label="Ruleset version" value={<Num value={CLASS_VERSION} />} sub="bumped on any definition change" />
        <Kpi label="Measure version" value={<Num value={MEASURE_VERSION} />} sub="so a restatement can be split" />
        <Kpi
          label="Rows behind"
          value={<Num value={pending} />}
          sub={pending > 0 ? "the replay picks these up" : "every row at the current version"}
          tone={pending > 0 ? "warn" : undefined}
        />
        <Kpi
          label="Overrides"
          value={<Num value={overrides.length} />}
          sub={`${overrides.filter((o) => o.redundant).length} the rules have caught up with`}
        />
      </KpiGrid>

      {/* Restatement first. This is the panel that did not exist, and its absence is why
          an 8,376,142.17 move in operating revenue could not be attributed to any row. */}
      <Section title="Restatement">
        {drift.length === 0 ? (
          <AdminEmpty>
            No closed period has moved since it was snapshotted. Snapshots are keyed on the version pair, not on a date,
            because a definition change is not an event in the period it changes.
          </AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Measure</th>
                  <th className="num">When closed</th>
                  <th>At</th>
                  <th className="num">Now</th>
                  <th>At</th>
                  <th className="num">Moved</th>
                </tr>
              </thead>
              <tbody>
                {drift.map((d) => (
                  <tr key={`${d.periodKey}:${d.measureId}`}>
                    <td>{d.periodKey}</td>
                    <td>{d.label}</td>
                    <td className="num adm-dim">
                      <Money amount={d.first} />
                    </td>
                    <td className="text-xs adm-faint">{d.firstVersions}</td>
                    <td className="num">
                      <Money amount={d.latest} />
                    </td>
                    <td className="text-xs adm-faint">{d.latestVersions}</td>
                    <td className="num">
                      <Delta amount={d.delta} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Versions">
        {versions.length === 0 ? (
          <AdminEmpty>No version has been applied since the log was added.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th className="num">Version</th>
                  <th>Applied</th>
                  <th>Build</th>
                  <th className="num">Scanned</th>
                  <th className="num">Changed</th>
                  <th className="num">Money moved</th>
                  <th>Transitions</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.version}>
                    <td className="num">{v.version}</td>
                    <td className="whitespace-nowrap adm-dim">{formatAdminDate(v.appliedAt, "minute")}</td>
                    {/* railway up uploads a working tree, not a git ref, so the deploy
                        script stamps the commit before the upload. A null here means
                        the build predates that, and it says so rather than guessing. */}
                    <td className="adm-dim">
                      {v.gitSha ? (
                        <span title={v.gitSha}>{v.gitSha.slice(0, 7)}</span>
                      ) : (
                        <span className="adm-faint">commit not stamped</span>
                      )}
                    </td>
                    <td className="num adm-dim">
                      <Num value={v.rowsScanned} />
                    </td>
                    <td className="num">
                      <Num value={v.rowsChanged} />
                    </td>
                    <td className="num">
                      <Delta amount={v.moved} />
                    </td>
                    <td className="max-w-[24rem] truncate text-xs adm-dim">
                      {v.transitions.map((t) => `${t.from} to ${t.to} (${t.rows})`).join(" · ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section
        title="Dry run"
        action={
          wouldChange > 0 ? <Pill tone="warn">{wouldChange} rows would move</Pill> : <Pill tone="pos">no change</Pill>
        }
      >
        {"skipped" in dry || dry.transitions.length === 0 ? (
          <AdminEmpty>
            The current ruleset reproduces every row it was asked about. A dry run reads one representative batch and writes
            nothing.
          </AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>From</th>
                  <th>To</th>
                  <th className="num">Rows</th>
                  <th className="num">Gross</th>
                </tr>
              </thead>
              <tbody>
                {dry.transitions.map((t, i) => (
                  <tr key={i}>
                    <td>{[t.from, t.fromSub].filter(Boolean).join(" / ")}</td>
                    <td>{[t.to, t.toSub].filter(Boolean).join(" / ")}</td>
                    <td className="num">
                      <Num value={t.rows} />
                    </td>
                    <td className="num">
                      <Money amount={t.gross} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Reclass log" action={<Pill>{events.length} most recent</Pill>}>
        {events.length === 0 ? (
          <AdminEmpty>No posting has changed verdict since the log was added.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Posting</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="num">Amount</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap adm-dim">{formatAdminDate(e.at, "minute")}</td>
                    <td className="adm-dim">{e.postingId}</td>
                    <td>{e.from}</td>
                    <td>{e.to}</td>
                    <td className="num">
                      <Delta amount={e.amount} />
                    </td>
                    {/* RECONSTRUCTED means the labels are exact and the timestamp is the
                        commit's deploy time, not the moment the row actually moved. */}
                    <td>
                      <Pill tone={e.source === "OBSERVED" ? undefined : "warn"}>{e.source.toLowerCase()}</Pill>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Rules by residual">
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th className="num">Rows</th>
                  <th className="num">Gross</th>
                </tr>
              </thead>
              <tbody>
                {residuals.rules.map((r) => (
                  <tr key={r.ruleKey}>
                    <td>{r.ruleKey}</td>
                    <td className="num adm-dim">
                      <Num value={r.rows} />
                    </td>
                    <td className="num">
                      <Money amount={r.gross} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>

        <Section title="Plugin systems">
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>System</th>
                  <th className="num">Rows</th>
                  <th>First seen</th>
                </tr>
              </thead>
              <tbody>
                {residuals.plugins.map((p) => (
                  <tr key={p.pluginSystem}>
                    <td>{p.pluginSystem}</td>
                    <td className="num adm-dim">
                      <Num value={p.rows} />
                    </td>
                    <td className="whitespace-nowrap adm-dim">{formatAdminDate(p.firstSeen, "date")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {/* Case-normalised EXACT equality, never substring: prod carries `business`
              at 3 rows and `BusinessPlugin` at 402 as separate real systems. */}
          <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
            Matched on exact case-normalised equality. A substring test would merge two systems whose names share a stem.
          </div>
        </Section>
      </div>

      <Section title="Override register">
        {overrides.length === 0 ? (
          <AdminEmpty>No posting carries an owner override.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Posting</th>
                  <th>Forced to</th>
                  <th>Rules said</th>
                  <th>Reason</th>
                  <th>Made</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {overrides.map((o) => (
                  <tr key={`${o.accountId}:${o.postingId}`}>
                    <td className="adm-dim">{o.postingId}</td>
                    <td>{[o.class, o.subclass].filter(Boolean).join(" / ")}</td>
                    <td className="adm-dim">
                      {[o.supersededClass, o.supersededRuleKey].filter(Boolean).join(" / ") || "-"}
                    </td>
                    <td className="max-w-[24rem] truncate text-xs adm-dim">{o.reason}</td>
                    <td className="whitespace-nowrap adm-dim">{formatAdminDate(o.createdAt, "date")}</td>
                    <td>{o.redundant && <Pill tone="warn">rules agree now</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
          Overrides are keyed on the account and posting id, never on a row id, so they survive a rebuild of the mirror. They
          apply after the ruleset rather than instead of it, which is what lets this register show when the rules have caught
          up and an override can be retired.
        </div>
      </Section>
    </div>
  );
}
