import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Section, Kpi, KpiGrid, Money, TableWrap, Pagination, AdminEmpty } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";
import { DepositResolveControls } from "./deposit-controls";

export const metadata = { title: "Unmatched deposits · GnomeBeacon" };
export const dynamic = "force-dynamic";

const BASE = "/admin/ads/deposits";
const HISTORY_TAKE = 50;

export default async function AdminAdDepositsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  await requireArea("ads");
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const page = Math.max(1, Number(sp.page ?? "1") || 1);

  const [open, agg, resolvedTotal] = await Promise.all([
    prisma.adUnmatchedDeposit.findMany({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, take: 100 }),
    prisma.adUnmatchedDeposit.aggregate({ where: { status: "OPEN" }, _count: true, _sum: { amount: true } }),
    prisma.adUnmatchedDeposit.count({ where: { status: "RESOLVED" } }),
  ]);
  const totalPages = Math.max(1, Math.ceil(resolvedTotal / HISTORY_TAKE));
  const histPage = Math.min(page, totalPages);
  const resolved = await prisma.adUnmatchedDeposit.findMany({
    where: { status: "RESOLVED" },
    orderBy: { resolvedAt: "desc" },
    take: HISTORY_TAKE,
    skip: (histPage - 1) * HISTORY_TAKE,
  });

  const uuids = [...new Set(open.map((d) => d.initiatorUuid).filter((u): u is string => !!u))];
  const identities = uuids.length
    ? await prisma.identity.findMany({
        where: { mcUuid: { in: uuids } },
        select: { id: true, mcUuid: true, mcName: true, discordId: true },
      })
    : [];
  const byUuid = new Map(identities.map((i) => [i.mcUuid!, i]));

  const results = q
    ? await prisma.identity.findMany({
        where: { OR: [{ mcName: { contains: q, mode: "insensitive" } }, { discordId: q }] },
        take: 10,
        select: { id: true, mcName: true, discordId: true, mcUuid: true },
      })
    : [];

  const resolverIds = [...new Set(resolved.map((r) => r.resolvedBy).filter((v): v is string => !!v))];
  const resolvers = resolverIds.length
    ? await prisma.user.findMany({ where: { id: { in: resolverIds } }, select: { id: true, name: true } })
    : [];
  const resolverName = new Map(resolvers.map((u) => [u.id, u.name ?? u.id]));

  return (
    <div className="flex flex-col gap-6">
      <Section title="Open deposits" bare>
        <KpiGrid>
          <Kpi label="open" tone={agg._count ? "warn" : undefined} value={agg._count} />
          <Kpi
            label="total held"
            tone={agg._count ? "warn" : undefined}
            value={<Money amount={agg._sum.amount ? agg._sum.amount.toFixed(2) : "0.00"} />}
          />
        </KpiGrid>
      </Section>

      <Section title="Find an identity" bare>
        <form method="get" className="flex flex-wrap items-center gap-2">
          <input name="q" defaultValue={q} placeholder="MC name or Discord id" className="adm-input w-64" />
          <button className="adm-btn">Search</button>
        </form>
        {q && (
          <div className="adm-card overflow-hidden">
            {results.length === 0 ? (
              <AdminEmpty>No identity matches.</AdminEmpty>
            ) : (
              <TableWrap>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>MC name</th>
                      <th>Discord id</th>
                      <th>Identity id</th>
                      <th>Linked uuid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((i) => (
                      <tr key={i.id}>
                        <td>{i.mcName ?? "·"}</td>
                        <td className="font-mono text-xs">{i.discordId}</td>
                        <td className="font-mono text-xs">{i.id}</td>
                        <td className="font-mono text-xs adm-faint">{i.mcUuid ?? "·"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </div>
        )}
      </Section>

      <Section title="Holding queue" bare>
        {open.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No unmatched deposits.</AdminEmpty>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {open.map((d) => {
              const hit = d.initiatorUuid ? byUuid.get(d.initiatorUuid) : undefined;
              return (
                <div key={d.id} className="adm-card flex flex-col gap-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="font-medium text-[color:var(--adm-text)]">
                      {hit?.mcName ?? <span className="font-mono text-xs">{d.initiatorUuid ?? "unknown payer"}</span>}
                    </span>
                    <span className="flex items-center gap-3 text-xs">
                      <Money amount={d.amount.toFixed(2)} />
                      <span className="adm-num adm-faint">{formatAdminDate(d.createdAt)} UTC</span>
                    </span>
                  </div>
                  {d.memo && <p className="text-xs adm-dim">Memo: {d.memo}</p>}
                  {hit?.mcName && d.initiatorUuid && (
                    <p className="font-mono text-[10px] adm-faint">{d.initiatorUuid}</p>
                  )}
                  <DepositResolveControls
                    depositId={d.id}
                    amount={d.amount.toFixed(2)}
                    suggestion={hit ? { identityId: hit.id, mcName: hit.mcName, discordId: hit.discordId } : null}
                  />
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="Resolved">
        {resolved.length === 0 ? (
          <AdminEmpty>No resolved deposits yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Payer</th>
                  <th className="num">Amount</th>
                  <th>Memo</th>
                  <th>Resolution</th>
                  <th>By</th>
                  <th className="num">Resolved</th>
                </tr>
              </thead>
              <tbody>
                {resolved.map((d) => (
                  <tr key={d.id}>
                    <td className="font-mono text-xs">{d.initiatorUuid ?? "·"}</td>
                    <td className="num">
                      <Money amount={d.amount.toFixed(2)} />
                    </td>
                    <td className="adm-dim text-xs">{d.memo ?? "·"}</td>
                    <td className="adm-dim text-xs">{d.resolution ?? "·"}</td>
                    <td className="text-xs">{d.resolvedBy ? resolverName.get(d.resolvedBy) ?? d.resolvedBy : "·"}</td>
                    <td className="num adm-faint">{d.resolvedAt ? formatAdminDate(d.resolvedAt) : "·"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="p-3">
          <Pagination page={histPage} totalPages={totalPages} basePath={BASE} sp={{ q: q || undefined }} />
        </div>
      </Section>
    </div>
  );
}
