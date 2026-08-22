import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { SITE_LABEL } from "@/lib/sites/labels";
import { formatAdminDate, selectOptions } from "@/lib/admin-format";
import {
  Section,
  Kpi,
  KpiGrid,
  Money,
  StatusPill,
  TableWrap,
  SortTh,
  Pagination,
  AutoSubmitSelect,
  AdminEmpty,
} from "@/components/admin/ui";
import { RedriveForm, AcknowledgeForm, ReconcilePassForm } from "./forms";

export const metadata = { title: "Money ops · GnomePay" };
export const dynamic = "force-dynamic";

const BASE = "/admin/money";
const PAGE_SIZE = 50;
const STATUSES = ["PENDING", "NEEDS_RECONCILE", "FAILED", "SENT"] as const;
const KINDS = ["withdraw", "transfer_player", "transfer_firm", "cross_site"] as const;
const ATTENTION_PENDING_MS = 5 * 60_000;

const SORT_COLS = { created: "createdAt", updated: "updatedAt", amount: "amount", attempts: "attempts" } as const;
type SortKey = keyof typeof SORT_COLS;

function fmtAge(from: Date): string {
  const mins = Math.floor((Date.now() - from.getTime()) / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function siteName(site: string): string {
  return SITE_LABEL[site] ?? site;
}

function destination(op: { kind: string; toSite: string | null; toLabel: string | null; toFirm: string | null; toUuid: string | null }): string {
  if (op.kind === "cross_site") return op.toSite ? siteName(op.toSite) : op.toLabel ?? "?";
  if (op.kind === "withdraw") return "linked account";
  if (op.kind === "transfer_firm") return op.toLabel ?? op.toFirm ?? "?";
  return op.toLabel ?? op.toUuid ?? "?";
}

export default async function AdminMoneyPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; kind?: string; page?: string; sort?: string; dir?: string }>;
}) {
  const me = await requireArea("money");
  const canWrite = can(me.role, "money", "write");
  const sp = await searchParams;

  const status = sp.status && ["attention", "all", ...STATUSES].includes(sp.status) ? sp.status : "attention";
  const kind = sp.kind && (KINDS as readonly string[]).includes(sp.kind) ? sp.kind : "";
  const sortKey: SortKey = sp.sort && sp.sort in SORT_COLS ? (sp.sort as SortKey) : "created";
  const dir = sp.dir === "asc" ? "asc" : "desc";

  const where: Prisma.MoneyOpWhereInput = {
    ...(kind ? { kind } : {}),
    ...(status === "attention"
      ? {
          OR: [
            { status: "NEEDS_RECONCILE" },
            { status: "FAILED", acknowledgedAt: null },
            { status: "PENDING", createdAt: { lt: new Date(Date.now() - ATTENTION_PENDING_MS) } },
          ],
        }
      : status !== "all"
        ? { status }
        : {}),
  };

  const [byStatus, total] = await Promise.all([
    prisma.moneyOp.groupBy({ by: ["status"], _count: true, _sum: { amount: true } }),
    prisma.moneyOp.count({ where }),
  ]);
  const summary = new Map(byStatus.map((r) => [r.status, { count: r._count, amount: r._sum.amount }]));

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(sp.page ?? "1") || 1), totalPages);
  const rows = await prisma.moneyOp.findMany({
    where,
    orderBy: { [SORT_COLS[sortKey]]: dir },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  const identities = await prisma.identity.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.identityId))] } },
    select: { id: true, mcName: true, discordId: true },
  });
  const identity = new Map(identities.map((i) => [i.id, i]));

  const ackerIds = [...new Set(rows.map((r) => r.acknowledgedBy).filter((v): v is string => !!v))];
  const ackers = ackerIds.length
    ? await prisma.user.findMany({ where: { id: { in: ackerIds } }, select: { id: true, name: true } })
    : [];
  const ackerName = new Map(ackers.map((u) => [u.id, u.name ?? u.id]));

  const sortSp = { status, kind: kind || undefined, sort: sortKey, dir };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Ops by status" bare>
        <KpiGrid>
          {STATUSES.map((s) => {
            const row = summary.get(s);
            const tone = s === "FAILED" ? "neg" : s === "SENT" ? "pos" : "warn";
            return (
              <Kpi
                key={s}
                label={s.toLowerCase().replace(/_/g, " ")}
                tone={row?.count ? tone : undefined}
                value={
                  <span>
                    {row?.count ?? 0}
                    <span className="adm-faint"> · </span>
                    <Money amount={row?.amount ? row.amount.toFixed(2) : "0.00"} />
                  </span>
                }
              />
            );
          })}
        </KpiGrid>
      </Section>

      <Section title="Money ops" right={<span className="adm-faint text-xs adm-num">{total}</span>}>
        <div className="flex flex-wrap items-center gap-2 p-3">
          <form method="get" className="flex flex-wrap gap-2">
            <AutoSubmitSelect
              name="status"
              defaultValue={status}
              aria-label="Status"
              options={[
                { value: "attention", label: "Needs attention" },
                { value: "all", label: "All statuses" },
                ...STATUSES.map((s) => ({ value: s, label: s })),
              ]}
            />
            <AutoSubmitSelect
              name="kind"
              defaultValue={kind}
              aria-label="Kind"
              options={selectOptions(KINDS, "All kinds", (v) => v.replace(/_/g, " "))}
            />
            <input type="hidden" name="sort" value={sortKey} />
            <input type="hidden" name="dir" value={dir} />
          </form>
          <div className="flex-1" />
          {canWrite && <ReconcilePassForm />}
        </div>

        {rows.length === 0 ? (
          <AdminEmpty>No money ops match.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <SortTh label="Created" col="created" sp={sortSp} basePath={BASE} />
                  <SortTh label="Updated" col="updated" sp={sortSp} basePath={BASE} />
                  <th>Kind</th>
                  <th>Route</th>
                  <th>Identity</th>
                  <SortTh label="Amount" col="amount" sp={sortSp} basePath={BASE} numeric />
                  <th>Status</th>
                  <SortTh label="Attempts" col="attempts" sp={sortSp} basePath={BASE} numeric />
                  <th className="num">Age</th>
                  <th>Error</th>
                  <th>Detail</th>
                  {canWrite && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((op) => {
                  const who = identity.get(op.identityId);
                  return (
                    <tr key={op.id}>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(op.createdAt)}</td>
                      <td className="adm-num adm-faint whitespace-nowrap">{formatAdminDate(op.updatedAt)}</td>
                      <td className="adm-faint text-[0.6rem] uppercase whitespace-nowrap">{op.kind.replace(/_/g, " ")}</td>
                      <td className="whitespace-nowrap">
                        {siteName(op.site)} <span className="adm-faint">→</span> {destination(op)}
                      </td>
                      <td className="truncate max-w-[10rem]" title={who?.discordId ?? op.identityId}>
                        {who?.mcName ?? who?.discordId ?? op.identityId.slice(0, 8)}
                      </td>
                      <td className="num">
                        <Money amount={op.amount.toFixed(2)} />
                      </td>
                      <td>
                        <StatusPill status={op.status} />
                        {op.acknowledgedAt && <div className="adm-faint text-[0.6rem]">acknowledged</div>}
                      </td>
                      <td className="num">{op.attempts}</td>
                      <td className="num adm-dim">{fmtAge(op.createdAt)}</td>
                      <td className="adm-neg text-[0.7rem] max-w-[14rem] truncate" title={op.error ?? ""}>
                        {op.error ?? ""}
                      </td>
                      <td>
                        <details>
                          <summary className="adm-link cursor-pointer text-xs">view</summary>
                          <dl className="mt-1 flex w-64 flex-col gap-1 whitespace-normal text-[0.7rem]">
                            <div>
                              <dt className="adm-kpi-label">Idempotency key</dt>
                              <dd className="adm-num break-all">{op.idempotencyKey}</dd>
                            </div>
                            {op.toUuid && (
                              <div>
                                <dt className="adm-kpi-label">To uuid</dt>
                                <dd className="adm-num break-all">{op.toUuid}</dd>
                              </div>
                            )}
                            {op.toFirm && (
                              <div>
                                <dt className="adm-kpi-label">To firm</dt>
                                <dd>{op.toFirm}</dd>
                              </div>
                            )}
                            <div>
                              <dt className="adm-kpi-label">Last attempt</dt>
                              <dd className="adm-num">{op.lastAttemptAt ? formatAdminDate(op.lastAttemptAt, "datetime") : "never"}</dd>
                            </div>
                            {op.error && (
                              <div>
                                <dt className="adm-kpi-label">Error</dt>
                                <dd className="adm-neg break-all">{op.error}</dd>
                              </div>
                            )}
                            {op.acknowledgedAt && (
                              <div>
                                <dt className="adm-kpi-label">Acknowledged</dt>
                                <dd>
                                  <span className="adm-num">{formatAdminDate(op.acknowledgedAt, "datetime")}</span>
                                  {op.acknowledgedBy && (
                                    <span className="adm-dim"> · {ackerName.get(op.acknowledgedBy) ?? op.acknowledgedBy}</span>
                                  )}
                                </dd>
                              </div>
                            )}
                          </dl>
                        </details>
                      </td>
                      {canWrite && (
                        <td>
                          <div className="flex items-center gap-2">
                            {(op.status === "FAILED" || op.status === "NEEDS_RECONCILE") && <RedriveForm opId={op.id} />}
                            {op.status === "FAILED" && !op.acknowledgedAt && <AcknowledgeForm opId={op.id} />}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="p-3">
          <Pagination page={page} totalPages={totalPages} basePath={BASE} sp={sortSp} />
        </div>
      </Section>
    </div>
  );
}
