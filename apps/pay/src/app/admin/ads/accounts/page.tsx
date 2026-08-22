import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { money, Decimal } from "@/lib/money";
import { fromDb } from "@/lib/ads/money";
import { FUNDED_STATES } from "@/lib/ads/accounts";
import { formatAdminDate, selectOptions } from "@/lib/admin-format";
import { Section, Kpi, KpiGrid, Pill, StatusPill, AdminEmpty, Money, Num, TableWrap, SortTh, Pagination, AutoSubmitSelect } from "@/components/admin/ui";
import { FreezeControls } from "./freeze-controls";

export const metadata = { title: "Accounts · GnomeBeacon" };
export const dynamic = "force-dynamic";

const BASE = "/admin/ads/accounts";
const PAGE_SIZE = 50;
const STATUSES = ["ACTIVE", "FROZEN"] as const;

const SORTS = {
  balance: (dir: "asc" | "desc") => ({ balance: dir }),
  unflushed: (dir: "asc" | "desc") => ({ unflushedSpend: dir }),
  campaigns: (dir: "asc" | "desc") => ({ campaigns: { _count: dir } }),
  created: (dir: "asc" | "desc") => ({ createdAt: dir }),
} as const;
type Sort = keyof typeof SORTS;

export default async function AdminAdAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; sort?: string; dir?: string; page?: string }>;
}) {
  const me = await requireArea("ads");
  const canFreeze = can(me.role, "money", "write");
  const sp = await searchParams;
  const status = (STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : "";
  const sort: Sort = sp.sort && sp.sort in SORTS ? (sp.sort as Sort) : "balance";
  const dir: "asc" | "desc" = sp.dir === "asc" ? "asc" : "desc";
  const where = status ? { status } : {};

  const [total, agg, frozenCount] = await Promise.all([
    prisma.adAccount.count({ where }),
    prisma.adAccount.aggregate({ _sum: { balance: true, unflushedSpend: true } }),
    prisma.adAccount.count({ where: { status: "FROZEN" } }),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, Number(sp.page ?? "1") || 1));

  const accounts = await prisma.adAccount.findMany({
    where,
    orderBy: SORTS[sort](dir),
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { _count: { select: { campaigns: true } } },
  });

  const accountIds = accounts.map((a) => a.id);
  const [identities, fundedCampaigns] = await Promise.all([
    prisma.identity.findMany({
      where: { id: { in: [...new Set(accounts.map((a) => a.identityId))] } },
      select: { id: true, mcName: true, discordId: true },
    }),
    accountIds.length
      ? prisma.campaign.findMany({
          where: { accountId: { in: accountIds }, status: { in: [...FUNDED_STATES] } },
          select: { accountId: true, totalBudget: true, spentTotal: true },
        })
      : [],
  ]);
  const identityBy = new Map(identities.map((i) => [i.id, i]));

  // Locked = the FUNDED_STATES escrow rule (accounts.ts): each funded campaign
  // reserves its unspent budget.
  const lockedBy = new Map<string, Decimal>();
  for (const c of fundedCampaigns) {
    const remaining = fromDb(c.totalBudget).minus(fromDb(c.spentTotal));
    if (remaining.gt(0)) lockedBy.set(c.accountId, (lockedBy.get(c.accountId) ?? money(0)).plus(remaining));
  }

  const rows = accounts.map((a) => {
    const locked = lockedBy.get(a.id) ?? money(0);
    const available = fromDb(a.balance).minus(fromDb(a.unflushedSpend)).minus(locked);
    return { a, identity: identityBy.get(a.identityId), locked, available };
  });

  const sortSp = { status: status || undefined, sort, dir };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Advertiser accounts" bare>
        <KpiGrid>
          <Kpi label="accounts" value={<Num value={total} />} />
          <Kpi label="frozen" tone={frozenCount ? "neg" : undefined} value={<Num value={frozenCount} />} />
          <Kpi label="advertiser credit" value={<Money amount={fromDb(agg._sum.balance ?? 0).toFixed(2)} />} />
          <Kpi label="unflushed spend" value={<Money amount={fromDb(agg._sum.unflushedSpend ?? 0).toFixed(2)} />} />
        </KpiGrid>
      </Section>

      <Section
        title="Accounts"
        right={
          <form method="get">
            <input type="hidden" name="sort" value={sort} />
            <input type="hidden" name="dir" value={dir} />
            <AutoSubmitSelect
              name="status"
              defaultValue={status}
              aria-label="Status"
              options={selectOptions(STATUSES, "All statuses")}
            />
          </form>
        }
        bare
      >
        {rows.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No ad accounts.</AdminEmpty>
          </div>
        ) : (
          <div className="adm-card">
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Advertiser</th>
                    <SortTh label="Balance" col="balance" sp={sortSp} basePath={BASE} numeric />
                    <SortTh label="Unflushed" col="unflushed" sp={sortSp} basePath={BASE} numeric />
                    <th className="num">Locked</th>
                    <th className="num">Available</th>
                    <SortTh label="Campaigns" col="campaigns" sp={sortSp} basePath={BASE} numeric />
                    <SortTh label="Created" col="created" sp={sortSp} basePath={BASE} />
                    <th>Status</th>
                    {canFreeze && <th>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.a.id}>
                      <td>
                        <Link href={`${BASE}/${r.a.id}`} className="adm-link" title={r.a.id}>
                          {r.identity?.mcName ?? "unlinked"}
                        </Link>
                        {r.identity?.discordId && (
                          <div className="adm-faint font-mono text-xs">discord {r.identity.discordId}</div>
                        )}
                      </td>
                      <td className="num">
                        <Money amount={fromDb(r.a.balance).toFixed(2)} />
                      </td>
                      <td className="num">
                        <Money amount={fromDb(r.a.unflushedSpend).toFixed(2)} />
                      </td>
                      <td className="num">
                        <Money amount={r.locked.toFixed(2)} />
                      </td>
                      <td className="num">
                        <Money amount={r.available.toFixed(2)} className={r.available.lt(0) ? "adm-neg" : undefined} />
                      </td>
                      <td className="num">
                        <Num value={r.a._count.campaigns} />
                      </td>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(r.a.createdAt, "date")}</td>
                      <td>
                        {r.a.status === "FROZEN" ? <Pill tone="neg">frozen</Pill> : <StatusPill status={r.a.status} />}
                      </td>
                      {canFreeze && (
                        <td>
                          <FreezeControls accountId={r.a.id} frozen={r.a.status === "FROZEN"} />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
        <Pagination page={page} totalPages={totalPages} basePath={BASE} sp={sortSp} />
      </Section>
    </div>
  );
}
