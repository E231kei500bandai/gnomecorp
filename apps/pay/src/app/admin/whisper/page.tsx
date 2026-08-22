import { requireArea } from "@/lib/auth";
import { deltaPct, whisperPageWindow } from "@/lib/whisper/window";
import { formatAdminDate } from "@/lib/admin-format";
import Link from "next/link";
import { getNetPosition, getWhisperOverview, getWhisperStatus } from "@/lib/whisper/queries";
import { getAttention } from "@/lib/whisper/attention";
import { getArrivals, getRibbon, getViews } from "@/lib/whisper/desk";
import { getFindings, getFindingCounts } from "@/lib/whisper/findings";
import { Ribbon, FindingsFold, Arrivals, StandingQuestions } from "@/components/admin/whisper-desk";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Kpi, KpiGrid, Pill, Money, Delta, Bars, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Whisper · GnomePay" };
export const dynamic = "force-dynamic";

export default async function WhisperOverviewPage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  await requireArea("whisper");
  const { window: w, months, prior } = await whisperPageWindow(await searchParams);
  const [status, overview, pos, signals, priorOverview, ribbon, openFindings, findingCounts, arrivals, views] =
    await Promise.all([
      getWhisperStatus(),
      getWhisperOverview(w),
      getNetPosition(),
      getAttention(w),
      prior ? getWhisperOverview(prior) : Promise.resolve(null),
      getRibbon(),
      getFindings("OPEN"),
      getFindingCounts(),
      getArrivals(30),
      getViews(),
    ]);

  const SEV = { critical: "neg", warn: "warn", info: undefined } as const;

  /** A figure means little on its own. Where a comparable prior period exists, the
   *  KPI carries the change against it and names what it is comparing to. */
  const vs = (current: string, priorValue: string | undefined) => {
    if (!priorOverview || priorValue === undefined) return undefined;
    const pct = deltaPct(current, priorValue);
    if (pct === null) return `no prior ${prior?.period.label ?? "period"}`;
    return (
      <>
        <span className={pct.startsWith("+") ? "adm-pos" : "adm-neg"}>{pct}</span>{" "}
        <span className="adm-faint">vs {prior?.period.label}</span>
        {w.partial ? <span className="adm-faint"> (partial)</span> : null}
      </>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="overview" period={w.period.key} />
        <div className="flex items-center gap-2">
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
          <PeriodPicker basePath="/admin/whisper" active={w.period.key} months={months} />
        </div>
      </div>

      {/* The Desk, above everything. The page used to open on a state scroll, which
          reads identically whether or not anything happened and so gets skimmed. */}
      <Ribbon ribbon={ribbon} />

      <FindingsFold open={openFindings} backlog={findingCounts.BACKLOG} />

      <Arrivals rows={arrivals} />

      <StandingQuestions views={views} />

      <Section title={w.period.label} bare>
        <KpiGrid cols={4}>
          <Kpi
            label="Estate own funds"
            value={<Money amount={pos.totalOwn} />}
            sub={pos.missing.length > 0 ? `excludes ${pos.missing.join(", ")}` : undefined}
          />
          <Kpi
            label="Revenue"
            value={<Money amount={overview.totals.revenue} />}
            sub={vs(overview.totals.revenue, priorOverview?.totals.revenue)}
          />
          <Kpi
            label="Spend"
            value={<Money amount={overview.totals.spend} />}
            sub={vs(overview.totals.spend, priorOverview?.totals.spend)}
          />
          <Kpi
            label="Profit"
            value={<Money amount={overview.totals.profit} />}
            tone={overview.totals.profit.startsWith("-") ? "neg" : "pos"}
            sub={vs(overview.totals.profit, priorOverview?.totals.profit)}
          />
        </KpiGrid>
      </Section>

      <Section title="Needs attention" bare>
        <div className="adm-card">
          {signals.length === 0 ? (
            <div className="p-3 text-xs adm-faint">Nothing needs a decision in this period.</div>
          ) : (
            signals.map((s) => (
              <div
                key={s.key}
                className="flex items-start gap-3 border-b border-[color:var(--adm-border)] p-3 last:border-b-0"
              >
                <span className="mt-0.5">
                  <Pill tone={SEV[s.severity]}>{s.severity}</Pill>
                </span>
                <div className="min-w-0">
                  <div className="text-sm">
                    {s.href ? (
                      <Link href={s.href} className="hover:text-[color:var(--adm-accent)]">
                        {s.title}
                      </Link>
                    ) : (
                      s.title
                    )}
                  </div>
                  <div className="mt-0.5 text-xs adm-dim">{s.detail}</div>
                </div>
              </div>
            ))
          )}
        </div>
      </Section>

      <Section title="Entities" bare>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {overview.entities.map((e) => (
            <div key={e.key} className="adm-card p-3">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-[color:var(--adm-text)]">{e.label}</span>
                <span className="adm-num text-[0.66rem] adm-faint">
                  spend <Money amount={e.spend} />
                </span>
              </div>
              <Bars height={40} data={overview.days.map((d, i) => ({ label: d, value: e.profitSeries[i] }))} />
              <div className="mt-2 flex items-center justify-between text-xs">
                <span className="adm-dim">
                  rev <Money amount={e.revenue} />
                </span>
                <Delta amount={e.profit} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Net position">
        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <th>Holder</th>
                <th className="num">Own funds</th>
                <th className="num">Custodial</th>
                <th className="num">In flight</th>
                <th>As of</th>
              </tr>
            </thead>
            <tbody>
              {pos.accounts.map((a) => (
                <tr key={a.label}>
                  <td className="whitespace-nowrap">{a.label}</td>
                  <td className="num">
                    {a.balance ? <Money amount={a.balance} /> : <span className="adm-faint">not synced</span>}
                  </td>
                  <td className="num adm-faint">n/a</td>
                  <td className="num adm-faint">n/a</td>
                  <td className="adm-dim whitespace-nowrap">{a.balanceAt ? formatAdminDate(a.balanceAt, "minute") : "-"}</td>
                </tr>
              ))}
              {pos.sites.map((s) => (
                <tr key={s.site}>
                  <td className="whitespace-nowrap">{s.site === "FUNDME" ? "GnomeFundMe" : "GnomeStack"}</td>
                  <td className="num">{s.own === null ? <span className="adm-faint">not synced</span> : <Money amount={s.own} />}</td>
                  <td className="num">{s.custodial === null ? <span className="adm-faint">-</span> : <Money amount={s.custodial} />}</td>
                  <td className="num">{s.inFlight === null ? <span className="adm-faint">-</span> : <Money amount={s.inFlight} />}</td>
                  <td className="adm-dim whitespace-nowrap">
                    {s.balanceAt ? (
                      formatAdminDate(s.balanceAt, "minute")
                    ) : s.asOfDay ? (
                      <span className="adm-faint">not observed</span>
                    ) : (
                      "never"
                    )}
                  </td>
                </tr>
              ))}
              {pos.beacon && (
                <tr>
                  <td className="whitespace-nowrap">GnomeBeacon</td>
                  <td className="num">
                    <Money amount={pos.beacon.surplus} />
                  </td>
                  <td className="num">
                    <Money amount={pos.beacon.advertiserCredit} />
                  </td>
                  <td className="num adm-faint">n/a</td>
                  <td className="adm-dim whitespace-nowrap">{formatAdminDate(pos.beacon.at, "minute")}</td>
                </tr>
              )}
            </tbody>
          </table>
        </TableWrap>
        {pos.unmappedTypes.length > 0 && (
          <div className="border-t border-[color:var(--adm-border)] p-3 text-xs adm-warn">
            {pos.unmappedTypes.join(", ")} counted in neither own funds nor custodial.
          </div>
        )}
      </Section>

      <Section title="Sync">
        {status.accounts.length === 0 && status.jobs.length === 0 ? (
          <AdminEmpty>No whisper accounts configured.</AdminEmpty>
        ) : (
          <div className="flex flex-col gap-2 p-3">
            <div className="flex flex-wrap gap-2">
              {status.accounts.map((a) => (
                <Pill key={a.label}>
                  {a.label} · {a.txns} txns
                </Pill>
              ))}
              {status.siteDays.map((s) => (
                <Pill key={s.site}>
                  {s.site} · {s.days} days
                </Pill>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              {status.jobs.map((j) => (
                <Pill key={j.name} tone={j.skipped ? "warn" : j.ok ? "pos" : "neg"}>
                  {j.name} · {j.skipped ? "skipped" : j.lastSuccessAt ? formatAdminDate(j.lastSuccessAt, "minute") : "never"}
                </Pill>
              ))}
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}
