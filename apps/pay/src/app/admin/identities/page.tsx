import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Decimal, toMoneyString } from "@/lib/money";
import { SITE_LABEL } from "@/lib/sites/labels";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, Pill, Money, Num, Pagination, SortTh, TableWrap, AdminEmpty } from "@/components/admin/ui";
import type { Prisma } from "@/generated/prisma/client";

export const metadata = { title: "Identities · GnomeBeacon" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

export default async function AdminIdentitiesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; sort?: string; dir?: string; page?: string }>;
}) {
  await requireArea("identity");
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const sort = sp.sort === "name" ? "name" : "created";
  const dir: "asc" | "desc" = sp.dir === "asc" ? "asc" : "desc";

  const where: Prisma.IdentityWhereInput = q
    ? {
        OR: [
          { mcName: { contains: q, mode: "insensitive" } },
          { discordId: q },
          { mcUuid: q.toLowerCase() },
        ],
      }
    : {};

  const total = await prisma.identity.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(sp.page ?? "1") || 1), totalPages);

  const identities = await prisma.identity.findMany({
    where,
    orderBy: sort === "name" ? { mcName: dir } : { firstSeenAt: dir },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { siteLinks: { select: { cachedBalance: true } } },
  });

  const ids = identities.map((i) => i.id);
  const adAccounts = ids.length
    ? await prisma.adAccount.findMany({
        where: { identityId: { in: ids } },
        select: { identityId: true, balance: true },
      })
    : [];
  const adByIdentity = new Map(adAccounts.map((a) => [a.identityId, a.balance]));

  const sortSp = { q: q || undefined, sort, dir };

  return (
    <div className="flex flex-col gap-5">
      <Section title="Identities" right={<span className="adm-faint text-xs">{total}</span>}>
        <form method="get" className="mb-3 flex flex-wrap gap-2">
          <input
            name="q"
            defaultValue={q}
            placeholder="minecraft name, discord id, or mc uuid"
            className="adm-input min-w-[14rem] flex-1"
            autoComplete="off"
          />
          <input type="hidden" name="sort" value={sort} />
          <input type="hidden" name="dir" value={dir} />
          <button type="submit" className="adm-btn">
            Search
          </button>
          {q && (
            <Link href="/admin/identities" className="adm-btn">
              Reset
            </Link>
          )}
        </form>

        {identities.length === 0 ? (
          <AdminEmpty>No identities{q ? ` matching "${q}"` : ""}.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <SortTh label="Minecraft" col="name" sp={sortSp} basePath="/admin/identities" />
                  <th>Discord</th>
                  <th>Link</th>
                  <th>Proven on</th>
                  <th className="num">Sites</th>
                  <th className="num">Balances</th>
                  <th className="num">Ad credit</th>
                  <SortTh label="Created" col="created" sp={sortSp} basePath="/admin/identities" numeric />
                </tr>
              </thead>
              <tbody>
                {identities.map((i) => {
                  const balanceSum = i.siteLinks.reduce<Decimal>(
                    (acc, l) => acc.plus(l.cachedBalance?.toString() ?? "0"),
                    new Decimal(0),
                  );
                  const adBalance = adByIdentity.get(i.id);
                  return (
                    <tr key={i.id}>
                      <td>
                        <Link href={`/admin/identities/${i.id}`} className="adm-link">
                          {i.mcName ?? "unlinked"}
                        </Link>
                      </td>
                      <td className="font-mono text-xs">{i.discordId}</td>
                      <td>
                        {i.linkStatus ? (
                          <Pill tone={i.linkStatus === "ACTIVE" ? "pos" : "neg"}>{i.linkStatus.toLowerCase()}</Pill>
                        ) : (
                          <span className="adm-faint text-xs">none</span>
                        )}
                      </td>
                      <td className="text-xs">{i.provenSite ? (SITE_LABEL[i.provenSite] ?? i.provenSite) : "·"}</td>
                      <td className="num">
                        <Num value={i.siteLinks.length} />
                      </td>
                      <td className="num">
                        <Money amount={toMoneyString(balanceSum)} />
                      </td>
                      <td className="num">
                        {adBalance != null ? <Money amount={adBalance.toFixed(2)} /> : <span className="adm-faint">·</span>}
                      </td>
                      <td className="num adm-faint">{formatAdminDate(i.firstSeenAt, "date")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}

        {totalPages > 1 && (
          <div className="mt-3">
            <Pagination page={page} totalPages={totalPages} basePath="/admin/identities" sp={sortSp} />
          </div>
        )}
      </Section>
    </div>
  );
}
