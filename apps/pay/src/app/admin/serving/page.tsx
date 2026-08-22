import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { lastUtcDays } from "@/lib/admin/overview";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, Pill, AdminEmpty, TableWrap, Num, Bars, KpiGrid, Kpi } from "@/components/admin/ui";

export const metadata = { title: "Serving · GnomeBeacon" };
export const dynamic = "force-dynamic";

const STALE_ZONE_MS = 48 * 3_600_000;
const BEACON_REJECT_SHARE = 0.05;

interface ServeAgg {
  requests: number;
  paidFills: number;
  houseFills: number;
  noFills: number;
  beaconRejects: number;
}

const EMPTY_AGG: ServeAgg = { requests: 0, paidFills: 0, houseFills: 0, noFills: 0, beaconRejects: 0 };

function fillRate(paid: number, requests: number): string {
  if (requests === 0) return "-";
  return ((paid / requests) * 100).toFixed(1) + "%";
}

export default async function AdminServingPage() {
  await requireArea("ads");
  const days14 = lastUtcDays(14);
  const days7 = lastUtcDays(7);

  const [zones, publishers, agg7, rows14] = await Promise.all([
    prisma.zone.findMany({ orderBy: [{ publisherId: "asc" }, { id: "asc" }] }),
    prisma.publisher.findMany({ select: { id: true, name: true } }),
    prisma.adServeDay.groupBy({
      by: ["publisherId", "zone"],
      where: { day: { gte: days7[0] } },
      _sum: { requests: true, paidFills: true, houseFills: true, noFills: true, beaconRejects: true },
    }),
    prisma.adServeDay.findMany({
      where: { day: { gte: days14[0] } },
      select: { publisherId: true, zone: true, day: true, requests: true },
    }),
  ]);

  const pubName = new Map(publishers.map((p) => [p.id, p.name]));
  const aggByKey = new Map<string, ServeAgg>(
    agg7.map((g) => [
      `${g.publisherId}|${g.zone}`,
      {
        requests: g._sum.requests ?? 0,
        paidFills: g._sum.paidFills ?? 0,
        houseFills: g._sum.houseFills ?? 0,
        noFills: g._sum.noFills ?? 0,
        beaconRejects: g._sum.beaconRejects ?? 0,
      },
    ]),
  );

  const now = Date.now();
  const rows = zones.map((z) => {
    const agg = aggByKey.get(`${z.publisherId}|${z.id}`) ?? EMPTY_AGG;
    aggByKey.delete(`${z.publisherId}|${z.id}`);
    return { key: `${z.publisherId}|${z.id}`, publisherId: z.publisherId, zoneId: z.id, zoneName: z.name, status: z.status, lastServedAt: z.lastServedAt, agg };
  });
  // Serve rows for zones no longer in the registry still show up (nothing hidden).
  for (const [key, agg] of aggByKey) {
    const [publisherId, zoneId] = key.split("|");
    rows.push({ key, publisherId, zoneId, zoneName: zoneId, status: "UNKNOWN", lastServedAt: null, agg });
  }

  const totals = rows.reduce(
    (t, r) => ({
      requests: t.requests + r.agg.requests,
      paidFills: t.paidFills + r.agg.paidFills,
      houseFills: t.houseFills + r.agg.houseFills,
      noFills: t.noFills + r.agg.noFills,
      beaconRejects: t.beaconRejects + r.agg.beaconRejects,
    }),
    { ...EMPTY_AGG },
  );
  const beaconUnhealthy = totals.paidFills > 0 && totals.beaconRejects / totals.paidFills > BEACON_REJECT_SHARE;

  // Per-zone 14-day request series.
  const reqByKeyDay = new Map<string, number>();
  for (const r of rows14) {
    const k = `${r.publisherId}|${r.zone}|${r.day}`;
    reqByKeyDay.set(k, (reqByKeyDay.get(k) ?? 0) + r.requests);
  }
  const zonesWithTraffic = rows.filter((r) => days14.some((d) => (reqByKeyDay.get(`${r.key}|${d}`) ?? 0) > 0));

  return (
    <div className="flex flex-col gap-6">
      {beaconUnhealthy && (
        <div className="adm-card p-3 text-sm adm-warn">
          Beacon rejects are {((totals.beaconRejects / totals.paidFills) * 100).toFixed(1)}% of paid fills over 7 days
          ({totals.beaconRejects} of {totals.paidFills}). Billing beacons are failing on embeds; check publisher pages.
        </div>
      )}

      <Section title="Last 7 days" bare>
        <KpiGrid cols={5}>
          <Kpi label="Requests" value={totals.requests} />
          <Kpi label="Paid fill rate" value={fillRate(totals.paidFills, totals.requests)} />
          <Kpi label="House fills" value={totals.houseFills} />
          <Kpi label="No fill" value={totals.noFills} />
          <Kpi label="Beacon rejects" value={totals.beaconRejects} tone={beaconUnhealthy ? "neg" : totals.beaconRejects ? "warn" : undefined} />
        </KpiGrid>
      </Section>

      <Section title="Zones, last 7 days">
        {rows.length === 0 ? (
          <AdminEmpty>No zones registered.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Publisher</th>
                  <th>Zone</th>
                  <th>Status</th>
                  <th className="num">Requests</th>
                  <th className="num">Paid fill</th>
                  <th className="num">House</th>
                  <th className="num">No fill</th>
                  <th className="num">Beacon rejects</th>
                  <th>Last served</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const servedAgo = r.lastServedAt ? now - r.lastServedAt.getTime() : null;
                  const staleServe = r.status === "ACTIVE" && (servedAgo === null || servedAgo > STALE_ZONE_MS);
                  return (
                    <tr key={r.key}>
                      <td className="whitespace-nowrap">{pubName.get(r.publisherId) ?? r.publisherId}</td>
                      <td className="whitespace-nowrap">
                        {r.zoneName} <span className="adm-num adm-faint text-[0.66rem]">{r.zoneId}</span>
                      </td>
                      <td>
                        <Pill tone={r.status === "ACTIVE" ? "pos" : undefined}>{r.status.toLowerCase()}</Pill>
                      </td>
                      <td className="num">
                        <Num value={r.agg.requests} />
                      </td>
                      <td className="num adm-num">{fillRate(r.agg.paidFills, r.agg.requests)}</td>
                      <td className="num">
                        <Num value={r.agg.houseFills} />
                      </td>
                      <td className="num">
                        <Num value={r.agg.noFills} />
                      </td>
                      <td className={`num adm-num ${r.agg.beaconRejects ? "adm-warn" : ""}`}>{r.agg.beaconRejects}</td>
                      <td className={`adm-num whitespace-nowrap ${staleServe ? "adm-warn" : "adm-dim"}`}>
                        {r.lastServedAt ? formatAdminDate(r.lastServedAt, "minute") : "never"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Requests, last 14 days" bare>
        {zonesWithTraffic.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No serve data yet.</AdminEmpty>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {zonesWithTraffic.map((r) => (
              <div key={r.key} className="adm-card p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-[color:var(--adm-text)]">
                    {pubName.get(r.publisherId) ?? r.publisherId} · {r.zoneName}
                  </span>
                </div>
                <Bars
                  height={48}
                  data={days14.map((d) => ({ label: d, value: reqByKeyDay.get(`${r.key}|${d}`) ?? 0 }))}
                />
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
