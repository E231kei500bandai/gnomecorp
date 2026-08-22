import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, Pill, Pagination, TableWrap, AdminEmpty } from "@/components/admin/ui";
import { RoleForm } from "./access-forms";
import type { Prisma } from "@/generated/prisma/client";

export const metadata = { title: "Access · GnomeBeacon" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

export default async function AdminAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  await requireArea("access");
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";

  const where: Prisma.UserWhereInput = q
    ? {
        OR: [
          { email: { contains: q, mode: "insensitive" } },
          { name: { contains: q, mode: "insensitive" } },
          { discordId: q },
        ],
      }
    : {};

  const total = await prisma.user.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(sp.page ?? "1") || 1), totalPages);

  const users = await prisma.user.findMany({
    where,
    orderBy: [{ role: "desc" }, { createdAt: "desc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    select: { id: true, name: true, email: true, discordId: true, role: true, createdAt: true },
  });

  const discordIds = users.map((u) => u.discordId).filter((d): d is string => !!d);
  const identities = discordIds.length
    ? await prisma.identity.findMany({
        where: { discordId: { in: discordIds } },
        select: { id: true, discordId: true, mcName: true },
      })
    : [];
  const identByDiscord = new Map(identities.map((i) => [i.discordId, i]));

  const pageSp = { q: q || undefined };

  return (
    <div className="flex flex-col gap-5">
      <Section title="Users" right={<span className="adm-faint text-xs">{total}</span>}>
        <form method="get" className="mb-3 flex flex-wrap gap-2">
          <input
            name="q"
            defaultValue={q}
            placeholder="email, name, or discord id"
            className="adm-input min-w-[14rem] flex-1"
            autoComplete="off"
          />
          <button type="submit" className="adm-btn">
            Search
          </button>
          {q && (
            <Link href="/admin/access" className="adm-btn">
              Reset
            </Link>
          )}
        </form>

        {users.length === 0 ? (
          <AdminEmpty>No users{q ? ` matching "${q}"` : ""}.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Discord</th>
                  <th>Minecraft</th>
                  <th>Role</th>
                  <th className="num">Joined</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const ident = u.discordId ? identByDiscord.get(u.discordId) : undefined;
                  return (
                    <tr key={u.id}>
                      <td className="max-w-[16rem] truncate">{u.email ?? u.name ?? u.id}</td>
                      <td className="font-mono text-xs">{u.discordId ?? "·"}</td>
                      <td>
                        {ident ? (
                          <Link href={`/admin/identities/${ident.id}`} className="adm-link">
                            {ident.mcName ?? "unlinked"}
                          </Link>
                        ) : (
                          <span className="adm-faint">·</span>
                        )}
                      </td>
                      <td>
                        <Pill tone={u.role === "SUPER_ADMIN" ? "warn" : u.role === "ADMIN" ? "pos" : undefined}>
                          {u.role.replace(/_/g, " ").toLowerCase()}
                        </Pill>
                      </td>
                      <td className="num adm-faint">{formatAdminDate(u.createdAt, "date")}</td>
                      <td>
                        {u.role === "SUPER_ADMIN" ? (
                          <span className="adm-faint text-xs">owner · locked</span>
                        ) : u.role === "ADMIN" ? (
                          <RoleForm userId={u.id} to="USER" />
                        ) : (
                          <RoleForm userId={u.id} to="ADMIN" />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}

        {totalPages > 1 && (
          <div className="mt-3">
            <Pagination page={page} totalPages={totalPages} basePath="/admin/access" sp={pageSp} />
          </div>
        )}
      </Section>

      <p className="text-xs adm-faint">
        SUPER_ADMIN is rooted in the SUPER_ADMIN_MC_UUIDS env var (web and worker); ADMIN_MC_UUIDS auto-grants
        ADMIN when a listed account links. The worker reapplies both every 5 minutes.
      </p>
    </div>
  );
}
