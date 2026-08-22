import Link from "next/link";
import { notFound } from "next/navigation";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SITE_LABEL } from "@/lib/sites/labels";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, Pill, StatusPill, Money, Kpi, KpiGrid, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Identity · GnomeBeacon" };
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  withdraw: "Withdraw",
  transfer_player: "Send to player",
  transfer_firm: "Send to firm",
  cross_site: "Move to site",
};

const STALE_MS = 15 * 60_000;

function ago(d: Date): string {
  const mins = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default async function AdminIdentityDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireArea("identity");
  const { id } = await params;

  const identity = await prisma.identity.findUnique({
    where: { id },
    include: { siteLinks: { orderBy: { site: "asc" } } },
  });
  if (!identity) notFound();

  const conflictOr: { discordId?: string; mcUuid?: string }[] = [{ discordId: identity.discordId }];
  if (identity.mcUuid) conflictOr.push({ mcUuid: identity.mcUuid });

  const [adAccount, ops, conflicts, challenges] = await Promise.all([
    prisma.adAccount.findUnique({
      where: { identityId: identity.id },
      select: { id: true, balance: true, unflushedSpend: true, status: true },
    }),
    prisma.moneyOp.findMany({ where: { identityId: identity.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.identityConflict.findMany({
      where: { status: "OPEN", OR: conflictOr },
      orderBy: { createdAt: "desc" },
      select: { id: true, kind: true, status: true, createdAt: true },
    }),
    prisma.linkChallenge.findMany({
      where: { discordId: identity.discordId },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Identity"
        right={
          <Link href="/admin/identities" className="adm-link text-xs">
            ← roster
          </Link>
        }
      >
        <div className="flex flex-wrap items-center gap-3 p-3">
          <div className="min-w-0">
            <div className="font-semibold">{identity.mcName ?? "unlinked"}</div>
            <div className="adm-faint break-all font-mono text-xs">{identity.mcUuid ?? "no canonical mc uuid"}</div>
            <div className="adm-faint break-all font-mono text-xs">discord {identity.discordId}</div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {identity.linkStatus ? (
              <Pill tone={identity.linkStatus === "ACTIVE" ? "pos" : "neg"}>{identity.linkStatus.toLowerCase()}</Pill>
            ) : (
              <Pill>no link</Pill>
            )}
            {identity.provenSite && <Pill>proven on {SITE_LABEL[identity.provenSite] ?? identity.provenSite}</Pill>}
          </div>
        </div>
        <div className="adm-faint flex flex-wrap gap-x-4 gap-y-1 px-3 pb-3 text-xs">
          <span>First seen {formatAdminDate(identity.firstSeenAt)}</span>
          {identity.linkedAt && <span>Linked {formatAdminDate(identity.linkedAt)}</span>}
          {identity.lastVerifiedAt && <span>Verified {formatAdminDate(identity.lastVerifiedAt)}</span>}
        </div>
      </Section>

      <Section title="Site links">
        {identity.siteLinks.length === 0 ? (
          <AdminEmpty>No site links.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Site user id</th>
                  <th>Minecraft</th>
                  <th>Linked</th>
                  <th className="num">Balance</th>
                  <th className="num">Balance at</th>
                </tr>
              </thead>
              <tbody>
                {identity.siteLinks.map((s) => {
                  const stale = !s.balanceUpdatedAt || Date.now() - s.balanceUpdatedAt.getTime() > STALE_MS;
                  return (
                    <tr key={s.id}>
                      <td>{SITE_LABEL[s.site] ?? s.site}</td>
                      <td className="font-mono text-xs">{s.siteUserId}</td>
                      <td className="text-xs">{s.mcName ?? "·"}</td>
                      <td>{s.linkedOnSite ? "yes" : "no"}</td>
                      <td className="num">
                        {s.cachedBalance != null ? (
                          <Money amount={s.cachedBalance.toFixed(2)} />
                        ) : (
                          <span className="adm-faint">·</span>
                        )}
                      </td>
                      <td className="num text-xs">
                        {s.balanceUpdatedAt ? (
                          <>
                            <span className="adm-faint">{formatAdminDate(s.balanceUpdatedAt)}</span>
                            {stale && <span className="adm-warn ml-1.5">stale · {ago(s.balanceUpdatedAt)}</span>}
                          </>
                        ) : (
                          <span className="adm-warn">never</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      {adAccount && (
        <Section
          title="Ad account"
          right={
            <Link href={`/admin/ads/accounts/${adAccount.id}`} className="adm-link text-xs">
              Open account
            </Link>
          }
          bare
        >
          <KpiGrid cols={3}>
            <Kpi label="Balance" value={<Money amount={adAccount.balance.toFixed(2)} />} />
            <Kpi label="Unflushed spend" value={<Money amount={adAccount.unflushedSpend.toFixed(2)} />} />
            <Kpi
              label="Status"
              value={adAccount.status.toLowerCase()}
              tone={adAccount.status === "FROZEN" ? "neg" : undefined}
            />
          </KpiGrid>
        </Section>
      )}

      {conflicts.length > 0 && (
        <Section
          title="Open conflicts"
          right={
            <Link href="/admin/conflicts" className="adm-link text-xs">
              Review
            </Link>
          }
        >
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Status</th>
                  <th className="num">Created</th>
                </tr>
              </thead>
              <tbody>
                {conflicts.map((c) => (
                  <tr key={c.id}>
                    <td className="text-xs">{c.kind.replace(/_/g, " ").toLowerCase()}</td>
                    <td>
                      <StatusPill status={c.status} />
                    </td>
                    <td className="num adm-faint">{formatAdminDate(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>
      )}

      <Section
        title="Money ops"
        right={
          <Link href="/admin/money" className="adm-link text-xs">
            Money queue
          </Link>
        }
      >
        {ops.length === 0 ? (
          <AdminEmpty>No money ops.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th className="num">Created</th>
                  <th>Kind</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {ops.map((o) => (
                  <tr key={o.id}>
                    <td className="num adm-faint">{formatAdminDate(o.createdAt)}</td>
                    <td className="text-xs">{KIND_LABEL[o.kind] ?? o.kind}</td>
                    <td className="text-xs">{SITE_LABEL[o.site] ?? o.site}</td>
                    <td className="max-w-[10rem] truncate text-xs">
                      {o.toLabel ?? o.toFirm ?? (o.toUuid ? o.toUuid.slice(0, 8) : "·")}
                    </td>
                    <td className="num">
                      <Money amount={o.amount.toFixed(2)} />
                    </td>
                    <td>
                      <StatusPill status={o.status} />
                    </td>
                    <td className="adm-dim max-w-[14rem] truncate text-xs" title={o.error ?? undefined}>
                      {o.error ?? "·"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section
        title="Link challenges"
        right={
          <Link href="/admin/ads/deposits" className="adm-link text-xs">
            Deposits queue
          </Link>
        }
      >
        {challenges.length === 0 ? (
          <AdminEmpty>No link challenges.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th className="num">Amount</th>
                  <th>Status</th>
                  <th>Resolved as</th>
                  <th className="num">Created</th>
                </tr>
              </thead>
              <tbody>
                {challenges.map((c) => (
                  <tr key={c.id}>
                    <td className="num">
                      <Money amount={c.amount.toFixed(2)} />
                    </td>
                    <td>
                      <StatusPill status={c.status} />
                    </td>
                    <td className="text-xs">{c.resolvedMcName ?? "·"}</td>
                    <td className="num adm-faint">{formatAdminDate(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}
