import { requireArea } from "@/lib/auth";
import { whisperPageWindow } from "@/lib/whisper/window";
import { getAdsRevenue, getWhisperStatus } from "@/lib/whisper/queries";
import { formatAdminDate } from "@/lib/admin-format";
import {
  getAdsReconcileSeries,
  getAdvertiserCredit,
  getDaypart,
  getFirmCash,
  getServing,
  getStrandedOps,
} from "@/lib/whisper/ads-rowsets";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Kpi, KpiGrid, StatusPill, Pill, Money, Num, Bars, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Ads · GnomeWhisper" };
export const dynamic = "force-dynamic";

export default async function WhisperAdsPage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  await requireArea("whisper");
  const { window: w, months } = await whisperPageWindow(await searchParams);
  const [ads, status, serving, daypart, credit, reconcile, stranded, firmCash] = await Promise.all([
    getAdsRevenue(w),
    getWhisperStatus(),
    getServing(w),
    getDaypart(w),
    getAdvertiserCredit(),
    getAdsReconcileSeries(w),
    getStrandedOps(),
    getFirmCash(w),
  ]);
  const pct = (v: number | null) => (v === null ? null : `${(v * 100).toFixed(1)}%`);
  const latestFirm = new Map<number, (typeof firmCash)[number]>();
  for (const f of firmCash) if (!latestFirm.has(f.accountId)) latestFirm.set(f.accountId, f);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="ads" period={w.period.key} />
        <div className="flex items-center gap-2">
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
          <PeriodPicker basePath="/admin/whisper/ads" active={w.period.key} months={months} />
        </div>
      </div>

      <Section title={w.period.label} bare>
        <KpiGrid cols={5}>
          <Kpi label="Ad revenue" value={<Money amount={ads.totals.revenue} />} />
          <Kpi label="Publisher share" value={<Money amount={ads.totals.publisherShare} />} />
          <Kpi label="Beacon net" value={<Money amount={ads.totals.net} />} tone={ads.totals.net.startsWith("-") ? "neg" : "pos"} />
          <Kpi label="Impressions" value={<Num value={ads.totals.impressions} />} />
          <Kpi label="Clicks" value={<Num value={ads.totals.clicks} />} />
        </KpiGrid>
      </Section>

      <Section title="Revenue by day" bare>
        <div className="adm-card p-3">
          <Bars height={56} data={ads.days.map((d, i) => ({ label: d, value: ads.revenueByDay[i] }))} />
        </div>
      </Section>

      <Section title="Campaigns">
        {ads.campaigns.length === 0 ? (
          <AdminEmpty>No campaign spend in this window.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Status</th>
                  <th className="num">Revenue</th>
                  <th className="num">Impressions</th>
                  <th className="num">Clicks</th>
                </tr>
              </thead>
              <tbody>
                {ads.campaigns.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap">{c.name}</td>
                    <td>
                      <StatusPill status={c.status} />
                    </td>
                    <td className="num">
                      <Money amount={c.spend} />
                    </td>
                    <td className="num">
                      <Num value={c.impressions} />
                    </td>
                    <td className="num">
                      <Num value={c.clicks} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Publishers">
        {ads.publishers.length === 0 ? (
          <AdminEmpty>No publisher activity in this window.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Publisher</th>
                  <th className="num">Revenue served</th>
                  <th className="num">Publisher share</th>
                  <th className="num">Impressions</th>
                </tr>
              </thead>
              <tbody>
                {ads.publishers.map((p) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap">{p.name}</td>
                    <td className="num">
                      <Money amount={p.revenue} />
                    </td>
                    <td className="num">
                      <Money amount={p.cost} />
                    </td>
                    <td className="num">
                      <Num value={p.impressions} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
      {/* Serving. AdServeDay holds requests against fills per publisher and zone and was
          referenced nowhere in the estate, so "why is my fill rate what it is" had never
          been answerable. */}
      <Section
        title="Serving"
        action={
          serving.partialWindow ? (
            <Pill tone="warn">counted from {serving.from}</Pill>
          ) : (
            <Pill>{serving.totals.requests.toLocaleString("en-US")} requests</Pill>
          )
        }
      >
        {serving.rows.length === 0 ? (
          <AdminEmpty>
            {serving.from === null
              ? "The serve counter has never written a row. These rates are absent, not zero."
              : "No request in this period."}
          </AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Publisher</th>
                  <th>Zone</th>
                  <th className="num">Requests</th>
                  <th className="num">Paid fills</th>
                  <th className="num">House fills</th>
                  <th className="num">No fill</th>
                  <th className="num">Rejected</th>
                  <th className="num">Fill rate</th>
                </tr>
              </thead>
              <tbody>
                {serving.rows.map((r) => (
                  <tr key={`${r.publisherId}:${r.zone}`}>
                    <td className="max-w-[14rem] truncate">{r.publisherId}</td>
                    <td>{r.zone}</td>
                    <td className="num adm-dim">{r.requests.toLocaleString("en-US")}</td>
                    <td className="num">{r.paidFills.toLocaleString("en-US")}</td>
                    <td className="num adm-dim">{r.houseFills.toLocaleString("en-US")}</td>
                    <td className="num adm-dim">{r.noFills.toLocaleString("en-US")}</td>
                    <td className="num adm-dim">{r.beaconRejects.toLocaleString("en-US")}</td>
                    {/* A rate over zero requests is undefined, not zero. Rendering 0%
                        would report a serving failure on a zone nobody called. */}
                    <td className="num">{pct(r.fillRate) ?? <span className="adm-faint">no requests</span>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={2}>Total</th>
                  <th className="num">{serving.totals.requests.toLocaleString("en-US")}</th>
                  <th className="num">{serving.totals.paidFills.toLocaleString("en-US")}</th>
                  <th className="num">{serving.totals.houseFills.toLocaleString("en-US")}</th>
                  <th className="num">{serving.totals.noFills.toLocaleString("en-US")}</th>
                  <th className="num">{serving.totals.beaconRejects.toLocaleString("en-US")}</th>
                  <th className="num">{pct(serving.totals.fillRate) ?? "-"}</th>
                </tr>
              </tfoot>
            </table>
          </TableWrap>
        )}
      </Section>

      {/* Viewer-LOCAL hour. A UTC daypart over a player base spread across time zones
          describes the server clock, not anybody's evening. */}
      <Section title="When ads are seen" action={daypart.from ? <Pill>local hour, from {daypart.from}</Pill> : undefined}>
        {daypart.hours.every((h) => h.impressions === 0) ? (
          <AdminEmpty>No impression carries a viewer-local hour in this period.</AdminEmpty>
        ) : (
          <div className="p-3">
            <Bars
              height={70}
              data={daypart.hours.map((h) => ({
                label: String(h.localHour),
                value: h.impressions,
                title: `${String(h.localHour).padStart(2, "0")}:00 local: ${h.impressions} impressions, ${h.clicks} clicks, ${h.spend}`,
              }))}
            />
            <div className="mt-1 flex justify-between text-[0.6rem] adm-faint">
              <span>00:00</span>
              <span>12:00</span>
              <span>23:00</span>
            </div>
          </div>
        )}
      </Section>

      <Section title="Advertiser credit">
        {credit.length === 0 ? (
          <AdminEmpty>No advertiser account.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">Balance</th>
                  <th className="num">Unflushed spend</th>
                  <th className="num">Committed</th>
                  <th className="num">Walkable</th>
                  <th className="num">Campaigns</th>
                </tr>
              </thead>
              <tbody>
                {credit.map((c) => (
                  <tr key={c.accountId}>
                    <td className="max-w-[16rem] truncate adm-dim">{c.ownerName ?? c.accountId}</td>
                    <td className="num">
                      <Money amount={c.balance} />
                    </td>
                    <td className="num adm-dim">
                      <Money amount={c.unflushedSpend} />
                    </td>
                    <td className="num adm-dim">
                      <Money amount={c.locked} />
                    </td>
                    {/* The product's own enforced formula. The raw balance overstates
                        what an advertiser could actually take out by the whole
                        committed budget. */}
                    <td className="num">
                      <Money amount={c.walkable} />
                    </td>
                    <td className="num adm-dim">{c.campaigns}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
          Walkable is balance minus unflushed spend minus committed budget, which is the formula the withdrawal path
          enforces. The figure here is the figure the button would allow.
        </div>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Beacon solvency">
          {reconcile.length === 0 ? (
            <AdminEmpty>No reconcile snapshot in this period.</AdminEmpty>
          ) : (
            <div className="p-3">
              <Bars
                height={60}
                data={reconcile.map((r) => ({
                  label: r.at.toISOString().slice(5, 10),
                  value: Number(r.drift),
                  title: `${r.at.toISOString()}: surplus ${r.drift}, ${r.solvent ? "solvent" : "INSOLVENT"}, ${r.driftCount} drifting`,
                }))}
              />
              <div className="mt-1 text-[0.62rem] adm-faint">
                Surplus per hourly snapshot. {reconcile.filter((r) => !r.solvent).length} of {reconcile.length} snapshots
                report insolvency.
              </div>
            </div>
          )}
        </Section>

        <Section
          title="Money in flight"
          action={stranded.length > 0 ? <Pill tone="warn">{stranded.length} not settled</Pill> : <Pill tone="pos">clear</Pill>}
        >
          {stranded.length === 0 ? (
            <AdminEmpty>Every money operation has reached a terminal state.</AdminEmpty>
          ) : (
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th>Status</th>
                    <th className="num">Amount</th>
                    <th className="num">Age</th>
                    <th>Last error</th>
                  </tr>
                </thead>
                <tbody>
                  {stranded.map((o) => (
                    <tr key={o.id}>
                      <td>{o.kind}</td>
                      <td>
                        <Pill tone={o.status === "FAILED" ? "neg" : "warn"}>{o.status.toLowerCase()}</Pill>
                      </td>
                      <td className="num">
                        <Money amount={o.amount} />
                      </td>
                      <td className="num adm-dim">{o.ageHours}h</td>
                      <td className="max-w-[18rem] truncate text-xs adm-dim">{o.lastError ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Section>
      </div>

      {latestFirm.size > 0 && (
        <Section title="Firm cash" action={<Pill>observed</Pill>}>
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Firm</th>
                  <th className="num">Account</th>
                  <th className="num">Treasury cash</th>
                  <th>Observed</th>
                </tr>
              </thead>
              <tbody>
                {[...latestFirm.values()].map((f) => (
                  <tr key={f.accountId}>
                    <td>{f.label ?? f.accountId}</td>
                    <td className="num adm-dim">{f.accountId}</td>
                    <td className="num">
                      <Money amount={f.treasuryCash} />
                    </td>
                    <td className="whitespace-nowrap adm-dim">{formatAdminDate(f.observedAt, "minute")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {/* Cash only, and never summed with the others. Most of it is money these
              firms hold for other people. */}
          <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
            Read through the public balance endpoint, so no firm token is involved. Cash only: the claim-type split comes
            from each site&apos;s own ledger, and a derived own-funds column would assert a split nobody measured. Not summed.
          </div>
        </Section>
      )}
    </div>
  );
}
