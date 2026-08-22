import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import {
  Section,
  Kpi,
  KpiGrid,
  Money,
  StatusPill,
  TableWrap,
  SortTh,
  Pagination,
  AdminEmpty,
  AutoSubmitSelect,
} from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";
import { RetryPayoutsForm, RetryWithdrawalsForm } from "./retry-controls";

export const metadata = { title: "Money out · GnomeBeacon" };
export const dynamic = "force-dynamic";

const BASE = "/admin/ads/payouts";
const QUEUE_TAKE = 25;
const SENT_TAKE = 50;
const ATTENTION_AGE_MS = 2 * 3_600_000;

// HELD is dead plumbing (nothing ever writes it); it stays out of every query and KPI.
const STATUSES = ["QUEUED", "FAILED", "NEEDS_RECONCILE", "SENT"] as const;
type QueueStatus = (typeof STATUSES)[number];

const FILTER_OPTIONS = [
  { value: "", label: "Needs attention" },
  { value: "QUEUED", label: "Queued" },
  { value: "FAILED", label: "Failed" },
  { value: "NEEDS_RECONCILE", label: "Needs reconcile" },
  { value: "ALL", label: "All statuses" },
];

const KPI_TONE: Record<QueueStatus, "pos" | "neg" | "warn"> = {
  QUEUED: "warn",
  FAILED: "neg",
  NEEDS_RECONCILE: "warn",
  SENT: "pos",
};

/** Default (no filter) = needs attention: FAILED/NEEDS_RECONCILE, or QUEUED older than 2h. */
function queueWhere(filter: string | undefined) {
  if (filter === "ALL") return { status: { in: [...STATUSES] } };
  if (filter && (STATUSES as readonly string[]).includes(filter)) return { status: filter as QueueStatus };
  const cutoff = new Date(Date.now() - ATTENTION_AGE_MS);
  return {
    OR: [
      { status: { in: ["FAILED", "NEEDS_RECONCILE"] as QueueStatus[] } },
      { status: "QUEUED" as QueueStatus, createdAt: { lt: cutoff } },
    ],
  };
}

function orderFor(sort: string, dir: "asc" | "desc") {
  if (sort === "amount") return { amount: dir };
  if (sort === "attempts") return { attempts: dir };
  return { createdAt: dir };
}

function age(from: Date): string {
  const m = Math.floor((Date.now() - from.getTime()) / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export default async function AdminAdPayoutsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const me = await requireArea("ads");
  const canRetry = can(me.role, "money", "write");
  const sp = await searchParams;

  // Four independent lists share the URL; `t` names the table the sort/page params
  // target (pq/ph = payout queue/history, wq/wh = withdrawal queue/history).
  const t = sp.t ?? "pq";
  const pageFor = (key: string) => (t === key ? Math.max(1, Number(sp.page ?? "1") || 1) : 1);
  const sortFor = (key: string) => (t === key && (sp.sort === "amount" || sp.sort === "attempts") ? sp.sort : "created");
  const dirFor = (key: string): "asc" | "desc" => (t === key && sp.dir === "asc" ? "asc" : "desc");
  const spFor = (key: string) => ({
    ps: sp.ps,
    ws: sp.ws,
    t: key,
    sort: t === key ? sp.sort : undefined,
    dir: t === key ? sp.dir : undefined,
  });

  const pWhere = queueWhere(sp.ps);
  const wWhere = queueWhere(sp.ws);

  const [pByStatus, wByStatus, pTotal, wTotal, phTotal, whTotal] = await Promise.all([
    prisma.publisherPayout.groupBy({ by: ["status"], where: { status: { in: [...STATUSES] } }, _count: true, _sum: { amount: true } }),
    prisma.adWithdrawal.groupBy({ by: ["status"], where: { status: { in: [...STATUSES] } }, _count: true, _sum: { amount: true } }),
    prisma.publisherPayout.count({ where: pWhere }),
    prisma.adWithdrawal.count({ where: wWhere }),
    prisma.publisherPayout.count({ where: { status: "SENT" } }),
    prisma.adWithdrawal.count({ where: { status: "SENT" } }),
  ]);
  const pSummary = new Map(pByStatus.map((r) => [r.status, { count: r._count, amount: r._sum.amount }]));
  const wSummary = new Map(wByStatus.map((r) => [r.status, { count: r._count, amount: r._sum.amount }]));

  const pages = {
    pq: { total: Math.max(1, Math.ceil(pTotal / QUEUE_TAKE)), page: 0 },
    wq: { total: Math.max(1, Math.ceil(wTotal / QUEUE_TAKE)), page: 0 },
    ph: { total: Math.max(1, Math.ceil(phTotal / SENT_TAKE)), page: 0 },
    wh: { total: Math.max(1, Math.ceil(whTotal / SENT_TAKE)), page: 0 },
  };
  for (const key of Object.keys(pages) as (keyof typeof pages)[]) {
    pages[key].page = Math.min(pageFor(key), pages[key].total);
  }

  const [pRows, wRows, phRows, whRows] = await Promise.all([
    prisma.publisherPayout.findMany({
      where: pWhere,
      orderBy: orderFor(sortFor("pq"), dirFor("pq")),
      skip: (pages.pq.page - 1) * QUEUE_TAKE,
      take: QUEUE_TAKE,
      include: { publisher: { select: { name: true } } },
    }),
    prisma.adWithdrawal.findMany({
      where: wWhere,
      orderBy: orderFor(sortFor("wq"), dirFor("wq")),
      skip: (pages.wq.page - 1) * QUEUE_TAKE,
      take: QUEUE_TAKE,
    }),
    prisma.publisherPayout.findMany({
      where: { status: "SENT" },
      orderBy: { sentAt: "desc" },
      skip: (pages.ph.page - 1) * SENT_TAKE,
      take: SENT_TAKE,
      include: { publisher: { select: { name: true } } },
    }),
    prisma.adWithdrawal.findMany({
      where: { status: "SENT" },
      orderBy: { sentAt: "desc" },
      skip: (pages.wh.page - 1) * SENT_TAKE,
      take: SENT_TAKE,
    }),
  ]);

  const campaignIds = [...new Set([...pRows, ...phRows].map((p) => p.campaignId))];
  const campaigns = campaignIds.length
    ? await prisma.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true, name: true } })
    : [];
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]));

  const identityIds = [...new Set([...wRows, ...whRows].map((w) => w.identityId))];
  const wIdentities = identityIds.length
    ? await prisma.identity.findMany({ where: { id: { in: identityIds } }, select: { id: true, mcName: true, discordId: true } })
    : [];
  const identityLabel = new Map(wIdentities.map((i) => [i.id, i.mcName ?? i.discordId]));

  const kpis = (summary: Map<string, { count: number; amount: { toFixed(n: number): string } | null }>) =>
    STATUSES.map((s) => {
      const row = summary.get(s);
      return (
        <Kpi
          key={s}
          label={s.toLowerCase().replace(/_/g, " ")}
          tone={row?.count ? KPI_TONE[s] : undefined}
          value={
            <span>
              {row?.count ?? 0}
              <span className="adm-faint"> · </span>
              <Money amount={row?.amount ? row.amount.toFixed(2) : "0.00"} />
            </span>
          }
        />
      );
    });

  return (
    <div className="flex flex-col gap-6">
      <Section title="Publisher payouts" bare>
        <KpiGrid>{kpis(pSummary)}</KpiGrid>
      </Section>

      <Section title="Payout queue" action={canRetry ? <RetryPayoutsForm /> : undefined}>
        <form method="get" className="flex flex-wrap gap-2 p-3">
          <AutoSubmitSelect name="ps" defaultValue={sp.ps ?? ""} aria-label="Payout status" options={FILTER_OPTIONS} />
          {sp.ws ? <input type="hidden" name="ws" value={sp.ws} /> : null}
        </form>
        {pRows.length === 0 ? (
          <AdminEmpty>No payouts here.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Publisher</th>
                  <th>Campaign</th>
                  <SortTh label="Amount" col="amount" sp={spFor("pq")} basePath={BASE} numeric />
                  <th>Status</th>
                  <SortTh label="Attempts" col="attempts" sp={spFor("pq")} basePath={BASE} numeric />
                  <th>Error</th>
                  <th className="num">Age</th>
                  <SortTh label="Created" col="created" sp={spFor("pq")} basePath={BASE} numeric />
                </tr>
              </thead>
              <tbody>
                {pRows.map((p) => (
                  <tr key={p.id}>
                    <td>{p.publisher.name}</td>
                    <td className="max-w-[14rem] truncate" title={p.campaignId}>
                      {campaignName.get(p.campaignId) ?? p.campaignId}
                    </td>
                    <td className="num">
                      <Money amount={p.amount.toFixed(2)} />
                    </td>
                    <td>
                      <StatusPill status={p.status} />
                    </td>
                    <td className="num">{p.attempts}</td>
                    <td className="max-w-[16rem] truncate adm-neg text-xs" title={p.error ?? ""}>
                      {p.error ?? "·"}
                    </td>
                    <td className="num adm-dim">{age(p.createdAt)}</td>
                    <td className="num adm-faint whitespace-nowrap">{formatAdminDate(p.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="p-3">
          <Pagination page={pages.pq.page} totalPages={pages.pq.total} basePath={BASE} sp={spFor("pq")} />
        </div>
      </Section>

      <Section title="Sent payouts">
        {phRows.length === 0 ? (
          <AdminEmpty>No sent payouts yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Publisher</th>
                  <th>Campaign</th>
                  <th className="num">Amount</th>
                  <th className="num">Impressions</th>
                  <th className="num">Treasury txn</th>
                  <th className="num">Sent</th>
                </tr>
              </thead>
              <tbody>
                {phRows.map((p) => (
                  <tr key={p.id}>
                    <td>{p.publisher.name}</td>
                    <td className="max-w-[14rem] truncate" title={p.campaignId}>
                      {campaignName.get(p.campaignId) ?? p.campaignId}
                    </td>
                    <td className="num">
                      <Money amount={p.amount.toFixed(2)} />
                    </td>
                    <td className="num">{p.impressions}</td>
                    <td className="num adm-faint">{p.dcapiTxnId != null ? String(p.dcapiTxnId) : "·"}</td>
                    <td className="num adm-faint whitespace-nowrap">{p.sentAt ? formatAdminDate(p.sentAt) : "·"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="p-3">
          <Pagination page={pages.ph.page} totalPages={pages.ph.total} basePath={BASE} sp={spFor("ph")} />
        </div>
      </Section>

      <Section title="Advertiser withdrawals" bare>
        <KpiGrid>{kpis(wSummary)}</KpiGrid>
      </Section>

      <Section title="Withdrawal queue" action={canRetry ? <RetryWithdrawalsForm /> : undefined}>
        <form method="get" className="flex flex-wrap gap-2 p-3">
          <AutoSubmitSelect name="ws" defaultValue={sp.ws ?? ""} aria-label="Withdrawal status" options={FILTER_OPTIONS} />
          {sp.ps ? <input type="hidden" name="ps" value={sp.ps} /> : null}
        </form>
        {wRows.length === 0 ? (
          <AdminEmpty>No withdrawals here.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Advertiser</th>
                  <th className="num">To account</th>
                  <SortTh label="Amount" col="amount" sp={spFor("wq")} basePath={BASE} numeric />
                  <th>Status</th>
                  <SortTh label="Attempts" col="attempts" sp={spFor("wq")} basePath={BASE} numeric />
                  <th>Error</th>
                  <th className="num">Age</th>
                  <SortTh label="Created" col="created" sp={spFor("wq")} basePath={BASE} numeric />
                </tr>
              </thead>
              <tbody>
                {wRows.map((w) => (
                  <tr key={w.id}>
                    <td>{identityLabel.get(w.identityId) ?? w.identityId}</td>
                    <td className="num">{w.toAccountId}</td>
                    <td className="num">
                      <Money amount={w.amount.toFixed(2)} />
                    </td>
                    <td>
                      <StatusPill status={w.status} />
                    </td>
                    <td className="num">{w.attempts}</td>
                    <td className="max-w-[16rem] truncate adm-neg text-xs" title={w.error ?? ""}>
                      {w.error ?? "·"}
                    </td>
                    <td className="num adm-dim">{age(w.createdAt)}</td>
                    <td className="num adm-faint whitespace-nowrap">{formatAdminDate(w.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="p-3">
          <Pagination page={pages.wq.page} totalPages={pages.wq.total} basePath={BASE} sp={spFor("wq")} />
        </div>
      </Section>

      <Section title="Sent withdrawals">
        {whRows.length === 0 ? (
          <AdminEmpty>No sent withdrawals yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Advertiser</th>
                  <th className="num">To account</th>
                  <th className="num">Amount</th>
                  <th className="num">Treasury txn</th>
                  <th className="num">Sent</th>
                </tr>
              </thead>
              <tbody>
                {whRows.map((w) => (
                  <tr key={w.id}>
                    <td>{identityLabel.get(w.identityId) ?? w.identityId}</td>
                    <td className="num">{w.toAccountId}</td>
                    <td className="num">
                      <Money amount={w.amount.toFixed(2)} />
                    </td>
                    <td className="num adm-faint">{w.dcapiTxnId != null ? String(w.dcapiTxnId) : "·"}</td>
                    <td className="num adm-faint whitespace-nowrap">{w.sentAt ? formatAdminDate(w.sentAt) : "·"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <div className="p-3">
          <Pagination page={pages.wh.page} totalPages={pages.wh.total} basePath={BASE} sp={spFor("wh")} />
        </div>
      </Section>
    </div>
  );
}
