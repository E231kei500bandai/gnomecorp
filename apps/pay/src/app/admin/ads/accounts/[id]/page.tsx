import Link from "next/link";
import { notFound } from "next/navigation";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { fromDb } from "@/lib/ads/money";
import { getAccountFunding } from "@/lib/ads/accounts";
import { formatAdminDate, selectOptions } from "@/lib/admin-format";
import { Section, Kpi, KpiGrid, Pill, StatusPill, AdminEmpty, Money, Delta, Num, TableWrap, Pagination, AutoSubmitSelect } from "@/components/admin/ui";
import { FreezeControls } from "../freeze-controls";

export const metadata = { title: "Account · GnomeBeacon" };
export const dynamic = "force-dynamic";

const LEDGER_PAGE_SIZE = 50;
const LEDGER_KINDS = ["DEPOSIT", "SPEND", "REFUND", "ADJUST"] as const;

export default async function AdminAdAccountPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ kind?: string; page?: string }>;
}) {
  const me = await requireArea("ads");
  const canFreeze = can(me.role, "money", "write");
  const { id } = await params;
  const sp = await searchParams;
  const kind = (LEDGER_KINDS as readonly string[]).includes(sp.kind ?? "") ? sp.kind! : "";

  const account = await prisma.adAccount.findUnique({ where: { id } });
  if (!account) notFound();

  const ledgerWhere = { accountId: id, ...(kind ? { kind: kind as (typeof LEDGER_KINDS)[number] } : {}) };
  const [identity, funding, campaigns, ledgerTotal, withdrawals, withdrawalTotal] = await Promise.all([
    prisma.identity.findUnique({
      where: { id: account.identityId },
      select: { mcName: true, mcUuid: true, discordId: true },
    }),
    getAccountFunding(id),
    prisma.campaign.findMany({
      where: { accountId: id },
      orderBy: { createdAt: "desc" },
      include: { publisher: { select: { name: true } } },
    }),
    prisma.adLedgerEntry.count({ where: ledgerWhere }),
    prisma.adWithdrawal.findMany({ where: { accountId: id }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.adWithdrawal.count({ where: { accountId: id } }),
  ]);

  const totalPages = Math.max(1, Math.ceil(ledgerTotal / LEDGER_PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, Number(sp.page ?? "1") || 1));
  const [ledger, unmatched] = await Promise.all([
    prisma.adLedgerEntry.findMany({
      where: ledgerWhere,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * LEDGER_PAGE_SIZE,
      take: LEDGER_PAGE_SIZE,
    }),
    identity?.mcUuid
      ? prisma.adUnmatchedDeposit.findMany({
          where: { initiatorUuid: identity.mcUuid },
          orderBy: { createdAt: "desc" },
          take: 10,
        })
      : [],
  ]);

  const basePath = `/admin/ads/accounts/${id}`;
  const pageSp = { kind: kind || undefined };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Advertiser account" bare>
        <div className="adm-card flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className="font-medium text-[color:var(--adm-text)]">{identity?.mcName ?? "unlinked"}</span>
              {account.status === "FROZEN" ? <Pill tone="neg">frozen</Pill> : <StatusPill status={account.status} />}
            </div>
            <div className="adm-faint font-mono text-xs">
              {account.id}
              {identity?.discordId && <> · discord {identity.discordId}</>}
              {identity?.mcUuid && <> · {identity.mcUuid}</>}
            </div>
          </div>
          {canFreeze && <FreezeControls accountId={account.id} frozen={account.status === "FROZEN"} />}
        </div>
        <div className="mt-2">
          <KpiGrid>
            <Kpi label="balance" value={<Money amount={funding.balance.toFixed(2)} />} />
            <Kpi label="unflushed spend" value={<Money amount={funding.unflushedSpend.toFixed(2)} />} />
            <Kpi label="locked in campaigns" value={<Money amount={funding.locked.toFixed(2)} />} />
            <Kpi
              label="available"
              tone={funding.available.lt(0) ? "neg" : undefined}
              value={<Money amount={funding.available.toFixed(2)} />}
            />
          </KpiGrid>
        </div>
      </Section>

      <Section title="Campaigns" right={<span className="adm-faint text-xs adm-num">{campaigns.length}</span>} bare>
        {campaigns.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No campaigns on this account.</AdminEmpty>
          </div>
        ) : (
          <div className="adm-card">
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th>Publisher</th>
                    <th>Status</th>
                    <th className="num">Spent / budget</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <Link href={`/ads/${c.id}`} className="adm-link" title={c.id}>
                          {c.name}
                        </Link>
                      </td>
                      <td>{c.publisher.name}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          <StatusPill status={c.status} />
                          {c.adminHold && <Pill tone="neg">admin hold</Pill>}
                        </div>
                      </td>
                      <td className="num">
                        <Money amount={fromDb(c.spentTotal).toFixed(2)} /> / <Money amount={fromDb(c.totalBudget).toFixed(2)} />
                      </td>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(c.createdAt, "date")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
      </Section>

      <Section
        title="Ledger"
        right={
          <form method="get">
            <AutoSubmitSelect
              name="kind"
              defaultValue={kind}
              aria-label="Kind"
              options={selectOptions(LEDGER_KINDS, "All kinds")}
            />
          </form>
        }
        bare
      >
        {ledger.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No ledger entries.</AdminEmpty>
          </div>
        ) : (
          <div className="adm-card">
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Kind</th>
                    <th className="num">Amount</th>
                    <th className="num">Balance after</th>
                    <th>Ref</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((e) => (
                    <tr key={e.id}>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(e.createdAt)}</td>
                      <td>
                        <StatusPill status={e.kind} />
                      </td>
                      <td className="num">
                        <Delta amount={fromDb(e.amount).toFixed(2)} />
                      </td>
                      <td className="num">
                        <Money amount={fromDb(e.balanceAfter).toFixed(2)} />
                      </td>
                      <td className="adm-dim text-xs">{e.ref ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        )}
        <Pagination page={page} totalPages={totalPages} basePath={basePath} sp={pageSp} />
      </Section>

      <Section title="Withdrawals" right={<span className="adm-faint text-xs adm-num">{withdrawalTotal}</span>} bare>
        {withdrawals.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No withdrawals.</AdminEmpty>
          </div>
        ) : (
          <div className="adm-card">
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th className="num">Amount</th>
                    <th>Status</th>
                    <th>Treasury txn</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {withdrawals.map((w) => (
                    <tr key={w.id}>
                      <td className="adm-num adm-dim whitespace-nowrap" title={w.id}>
                        {formatAdminDate(w.createdAt)}
                      </td>
                      <td className="num">
                        <Money amount={fromDb(w.amount).toFixed(2)} />
                      </td>
                      <td>
                        <StatusPill status={w.status} />
                      </td>
                      <td className="adm-num adm-faint">{w.dcapiTxnId?.toString() ?? "-"}</td>
                      <td className="adm-neg max-w-[16rem] truncate text-[0.7rem]" title={w.error ?? ""}>
                        {w.error ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            {withdrawalTotal > withdrawals.length && (
              <div className="px-3 py-2 text-xs adm-faint">
                Latest {withdrawals.length} of <Num value={withdrawalTotal} />
              </div>
            )}
          </div>
        )}
      </Section>

      {unmatched.length > 0 && (
        <Section title="Unmatched deposits from this player" bare>
          <div className="adm-card">
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Settled</th>
                    <th className="num">Amount</th>
                    <th>Memo</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {unmatched.map((d) => (
                    <tr key={d.id}>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(d.settledAt)}</td>
                      <td className="num">
                        <Money amount={fromDb(d.amount).toFixed(2)} />
                      </td>
                      <td className="adm-dim max-w-[20rem] truncate text-xs" title={d.memo ?? ""}>
                        {d.memo ?? "-"}
                      </td>
                      <td>
                        <StatusPill status={d.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </div>
        </Section>
      )}
    </div>
  );
}
