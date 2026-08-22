import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getViewerIdentity } from "@/lib/ads/viewer";
import { getUnifiedBalancesForUser } from "@/lib/identity";
import { formatMoney } from "@/lib/money";
import { SITE_LABEL } from "@/lib/sites/labels";
import { PageShell, PageHeader, Card, Stat, Money, StatusBadge } from "@/components/ui";
import { MoneyMover } from "./money-mover";
import { BeaconWithdraw } from "./beacon-withdraw";
import { ActivityPoller } from "./activity-poller";

export const metadata = { title: "Wallet · GnomePay" };
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  withdraw: "Withdraw",
  transfer_player: "Send to player",
  transfer_firm: "Send to firm",
  cross_site: "Move to site",
};
const PAGE_SIZE = 20;
const ACTIVE_WINDOW_MS = 30 * 60 * 1000;

interface ActivityRow {
  id: string;
  label: string;
  detail: string;
  amount: string;
  status: string;
  error: string | null;
  createdAt: Date;
  active: boolean;
}

function formatWhen(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function relativeTime(d: Date): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function recent(d: Date): boolean {
  return Date.now() - d.getTime() < ACTIVE_WINDOW_MS;
}

export default async function WalletPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  const identity = await getViewerIdentity();
  const data = await getUnifiedBalancesForUser(user.id);

  const take = page * PAGE_SIZE + 1;
  const [ops, adWithdrawals] = identity
    ? await Promise.all([
        prisma.moneyOp.findMany({ where: { identityId: identity.id }, orderBy: { createdAt: "desc" }, take }),
        prisma.adWithdrawal.findMany({ where: { identityId: identity.id }, orderBy: { createdAt: "desc" }, take }),
      ])
    : [[], []];

  const rows: ActivityRow[] = [
    ...ops.map((o) => ({
      id: `op-${o.id}`,
      label: KIND_LABEL[o.kind] ?? o.kind,
      detail: `from ${SITE_LABEL[o.site] ?? o.site}${o.toLabel ? ` to ${o.toLabel}` : ""}`,
      amount: o.amount.toString(),
      status: o.status,
      error: o.status === "FAILED" ? o.error : null,
      createdAt: o.createdAt,
      active: (o.status === "PENDING" || o.status === "NEEDS_RECONCILE") && recent(o.createdAt),
    })),
    ...adWithdrawals.map((w) => ({
      id: `wd-${w.id}`,
      label: "Ad credit withdraw",
      detail: "from GnomeBeacon",
      amount: w.amount.toString(),
      status: w.status,
      error: w.status === "FAILED" ? w.error : null,
      createdAt: w.createdAt,
      active: (w.status === "QUEUED" || w.status === "NEEDS_RECONCILE") && recent(w.createdAt),
    })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const visible = rows.slice(0, page * PAGE_SIZE);
  const hasMore = rows.length > page * PAGE_SIZE;
  const polling = rows.some((r) => r.active);

  const wallets = data.sites.map((s) => ({
    site: s.site,
    label: SITE_LABEL[s.site] ?? s.site,
    balance: formatMoney(s.balance),
    stale: s.stale,
    updatedAgo: s.balanceUpdatedAt ? relativeTime(s.balanceUpdatedAt) : null,
  }));
  const anyStale = data.sites.some((s) => s.stale);
  const beaconLocked = (data as { beaconLocked?: string }).beaconLocked ?? null;
  const beaconLockedHas = beaconLocked !== null && Number(beaconLocked) > 0;

  return (
    <PageShell width="office">
      <PageHeader
        title="Move your money"
        subtitle={data.linked && data.mcName ? `Linked as ${data.mcName}` : undefined}
        action={
          data.linked ? (
            <form
              action={async () => {
                "use server";
                await requireUser();
                revalidatePath("/wallet");
              }}
            >
              <button type="submit" className="gf-btn gf-btn-sm">
                Refresh
              </button>
            </form>
          ) : undefined
        }
      />

      {!data.linked ? (
        <Card>
          <p className="font-medium">Link a Minecraft account to move money.</p>
          <p className="mt-1 text-sm text-[color:var(--gf-muted)]">
            Your balances and withdrawals are matched to your linked account.
          </p>
          <Link href="/link" className="gf-btn gf-btn-primary mt-3 inline-flex">
            Link your account
          </Link>
        </Card>
      ) : (
        <>
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {wallets.length === 0 ? (
              <p className="text-sm text-[color:var(--gf-muted)]">No site wallets yet.</p>
            ) : (
              wallets.map((w) => (
                <Stat
                  key={w.site}
                  label={w.label}
                  value={<Money amount={w.balance} />}
                  sub={w.stale ? `stale${w.updatedAgo ? ` · ${w.updatedAgo}` : ""}` : undefined}
                />
              ))
            )}
            <Stat
              label="GnomeBeacon ad credit"
              value={<Money amount={data.beaconCredit} />}
              sub={
                beaconLockedHas ? (
                  <>
                    <Money amount={beaconLocked} /> locked in campaigns
                  </>
                ) : undefined
              }
            />
          </section>

          {anyStale && (
            <p className="text-xs text-[color:var(--gf-muted)]">
              Some balances did not refresh just now and show the last known value.
            </p>
          )}

          {(Number(data.beaconCredit) > 0 || beaconLockedHas) && (
            <BeaconWithdraw available={data.beaconCredit} locked={beaconLocked} mcName={data.mcName} />
          )}

          <MoneyMover
            wallets={wallets.map(({ site, label, balance }) => ({ site, label, balance }))}
            crossSiteEnabled={(process.env.CROSS_SITE_ENABLED ?? "").trim().toLowerCase() === "true"}
            mcName={data.mcName}
          />

          <section id="activity" className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">Recent activity</h2>
            {polling && <ActivityPoller />}
            {visible.length === 0 ? (
              <p className="text-sm text-[color:var(--gf-muted)]">No transfers yet.</p>
            ) : (
              <Card className="p-0">
                <ul className="flex flex-col divide-y divide-[color:var(--gf-border)]">
                  {visible.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="text-[color:var(--gf-text)]">{r.label}</span>
                        <span className="text-[color:var(--gf-muted)]"> {r.detail}</span>
                        <span className="block text-[11px] text-[color:var(--gf-faint)]">{formatWhen(r.createdAt)}</span>
                        {r.error && <span className="block text-[11px] text-[color:var(--gf-danger)]">{r.error}</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-3">
                        <span className="font-medium text-[color:var(--gf-text)]">
                          <Money amount={r.amount} />
                        </span>
                        <StatusBadge status={r.status} />
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {hasMore && (
              <div>
                <Link href={`/wallet?page=${page + 1}#activity`} className="gf-btn gf-btn-sm">
                  View more
                </Link>
              </div>
            )}
          </section>
        </>
      )}
    </PageShell>
  );
}
