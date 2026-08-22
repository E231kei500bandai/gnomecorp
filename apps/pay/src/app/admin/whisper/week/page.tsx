import { Fragment } from "react";
import { requireArea } from "@/lib/auth";
import { getCashBridge } from "@/lib/whisper/bridge";
import { getBalanceHistory } from "@/lib/whisper/balances";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { whisperPageWindow } from "@/lib/whisper/window";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Kpi, KpiGrid, Pill, Money, Delta, Bars, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Cash · GnomeWhisper" };
export const dynamic = "force-dynamic";

export default async function WhisperCashPage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  await requireArea("whisper");
  const { window: w, months } = await whisperPageWindow(await searchParams);
  const [bridge, balances, status] = await Promise.all([getCashBridge(w), getBalanceHistory(w), getWhisperStatus()]);

  const neg = (s: string) => s.startsWith("-");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="week" period={w.period.key} />
        <div className="flex items-center gap-2">
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
          <PeriodPicker basePath="/admin/whisper/week" active={w.period.key} months={months} />
        </div>
      </div>

      <Section title={w.period.label} bare>
        <KpiGrid cols={4}>
          <Kpi label="Opening cash" value={<Money amount={bridge.opening} />} sub="derived from the posting feed" />
          <Kpi
            label="Cash moved"
            value={<Delta amount={bridge.movement} />}
            tone={neg(bridge.movement) ? "neg" : "pos"}
            sub={w.partial ? "period still open" : undefined}
          />
          <Kpi label="Closing cash" value={<Money amount={bridge.closing} />} sub="derived from the posting feed" />
          <Kpi
            label="Operating result"
            value={<Delta amount={bridge.operating} />}
            tone={neg(bridge.operating) ? "neg" : "pos"}
            sub={<>rest is <Money amount={bridge.nonOperating} /> non-operating</>}
          />
        </KpiGrid>
      </Section>

      <Section title="Cash bridge">
        {w.empty ? (
          <AdminEmpty>No postings in this period.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Movement</th>
                  <th className="num">Postings</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="font-medium">Opening cash</td>
                  <td className="num adm-faint">-</td>
                  <td className="num">
                    <Money amount={bridge.opening} />
                  </td>
                </tr>
                {bridge.lines.map((l) => (
                  <Fragment key={l.key}>
                    <tr>
                      <td>{l.label}</td>
                      <td className="num adm-dim">{l.rows === 0 ? <span className="adm-faint">-</span> : l.rows}</td>
                      <td className="num">
                        <Delta amount={l.amount} />
                      </td>
                    </tr>
                    {l.sub
                      .filter((s) => s.rows > 0)
                      .map((s) => (
                        <tr key={`${l.key}:${s.key}`}>
                          <td className="pl-6 adm-dim">{s.label}</td>
                          <td className="num adm-faint">{s.rows}</td>
                          <td className="num adm-dim">
                            <Money amount={s.amount} />
                          </td>
                        </tr>
                      ))}
                  </Fragment>
                ))}
                <tr>
                  <td className="font-medium">Closing cash</td>
                  <td className="num adm-faint">-</td>
                  <td className="num">
                    <Money amount={bridge.closing} />
                  </td>
                </tr>
                <tr>
                  <td className="adm-dim">Unexplained</td>
                  <td className="num adm-faint">-</td>
                  <td className="num">
                    <Money amount={bridge.residual} />
                  </td>
                </tr>
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Closing balance by day" bare>
        <div className="adm-card p-3">
          {balances.totals.length === 0 ? (
            <AdminEmpty>No balance history for this period.</AdminEmpty>
          ) : (
            <>
              <Bars
                height={64}
                data={balances.totals.map((p) => ({
                  label: p.day,
                  value: Number(p.derived),
                  title: `${p.day}: ${p.derived}`,
                }))}
              />
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                {balances.accounts.map((a) => (
                  <Pill key={a.accountId}>
                    {a.label} · <Money amount={a.points[a.points.length - 1]?.derived ?? "0.00"} />
                  </Pill>
                ))}
              </div>
            </>
          )}
        </div>
      </Section>

      <Section title="Feed tie" bare>
        <div className="adm-card flex flex-wrap items-center gap-3 p-3 text-xs">
          {balances.unproven ? (
            <>
              <Pill tone="warn">not yet proven</Pill>
              <span className="adm-faint">
                No independent balance observation in this period. History before the accrual started is rolled back
                through the same sum it would be checked against, so it can only agree with itself.
              </span>
            </>
          ) : balances.breaks.length === 0 ? (
            <>
              <Pill tone="pos">tied</Pill>
              <span className="adm-faint">
                {balances.observedDays} observed {balances.observedDays === 1 ? "day" : "days"} where the posting feed and
                the balance endpoint agree. Detects a missing or duplicated posting, and nothing else: a misclassified
                posting ties perfectly.
              </span>
            </>
          ) : (
            <>
              <Pill tone="neg">break</Pill>
              <div className="flex flex-col gap-1">
                {balances.breaks.map((b) => (
                  <span key={`${b.label}:${b.from}`}>
                    {b.label} disagreed from {b.from} to {b.to}, last drift <Delta amount={b.drift} />
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-2 text-xs adm-faint">
        <Pill>derived</Pill>
        <span>
          Opening and closing are sums over the posting feed, so the unexplained line is an identity rather than a check
          that can fail. The feed tie above is the check that can.
        </span>
      </div>
    </div>
  );
}
