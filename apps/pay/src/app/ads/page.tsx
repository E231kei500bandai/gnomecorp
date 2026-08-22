import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { formatMoney, money } from "@/lib/money";
import { fromDb } from "@/lib/ads/money";
import { getAdContext } from "@/lib/actions/ads";
import {
  SubmitCampaignForm,
  PauseCampaignForm,
  CloseCampaignForm,
  DeleteCampaignForm,
  DepositPoller,
} from "./campaign-actions";
import { PageShell, PageHeader, Card, EmptyState, Stat, Money, StatusBadge } from "@/components/ui";

export const metadata = { title: "GnomeBeacon · GnomePay" };
export const dynamic = "force-dynamic";

function since(d: Date): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const FILTERS: Record<string, { label: string; statuses: string[] }> = {
  running: { label: "Running", statuses: ["ACTIVE", "PAUSED", "PENDING_REVIEW"] },
  drafts: { label: "Drafts", statuses: ["DRAFT", "REJECTED"] },
  finished: { label: "Finished", statuses: ["COMPLETED"] },
};

export default async function AdsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string }>;
}) {
  await requireUser();
  const { show } = await searchParams;
  const ctx = await getAdContext();
  const filter = show ? FILTERS[show] : undefined;
  const visible = ctx.linked
    ? filter
      ? ctx.campaigns.filter((c) => filter.statuses.includes(c.status))
      : ctx.campaigns
    : [];

  return (
    <PageShell>
      <PageHeader
        title="Campaigns"
        action={
          ctx.linked ? (
            <Link href="/ads/new" className="gf-btn gf-btn-primary">
              New campaign
            </Link>
          ) : undefined
        }
      />

      {!ctx.linked ? (
        <Card>
          <p className="font-medium">Link a Minecraft account to advertise.</p>
          <p className="mt-1 text-sm text-[color:var(--gf-muted)]">
            Ad funding is matched to your in-game deposits, so you need a linked Minecraft account.
          </p>
          <Link href="/link?from=ads" className="gf-btn gf-btn-primary gf-btn-sm mt-3 inline-block">
            Link your account
          </Link>
        </Card>
      ) : (
        <>
          <DepositPoller balance={ctx.funding.balance} unmatchedCount={ctx.unmatched.count} />
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat
              label="Available"
              value={<Money amount={ctx.funding.available} />}
              sub={
                <>
                  free to fund a campaign or{" "}
                  <Link href="/wallet" className="gf-link">
                    withdraw
                  </Link>
                </>
              }
              tone="primary"
            />
            <Stat
              label="Locked in campaigns"
              value={<Money amount={ctx.funding.locked} />}
              sub="reserved until they finish"
            />
            <Stat
              label="Total balance"
              value={<Money amount={ctx.funding.balance} />}
              sub={ctx.mcName ?? "your account"}
            />
          </div>

          <Card>
            <div className="text-xs font-medium">Add credit</div>
            <p className="mt-1 text-xs text-[color:var(--gf-muted)]">
              Pay <span className="font-mono text-[color:var(--gf-text)]">{env.adsDepositAccountName()}</span> in-game from
              your linked account{ctx.mcName ? <> (<span className="font-mono">{ctx.mcName}</span>)</> : ""} and it is
              credited here within a minute or two. This page updates itself.
            </p>
            <div className="gf-inset mt-2 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-[color:var(--gf-muted)]">In-game command</div>
              <code className="mt-0.5 block font-mono text-sm text-[color:var(--gf-primary)]">
                /firm pay into {env.adsDepositAccountName()} &lt;amount&gt;
              </code>
            </div>
            <p className="mt-2 text-[11px] text-[color:var(--gf-muted)]">
              A campaign locks its full budget when you submit it for review. The unspent part is released when it
              finishes or you close it.
            </p>
          </Card>

          {ctx.unmatched.count > 0 && (
            <Card className="border-[color:var(--gf-warn)]">
              <p className="text-sm text-[color:var(--gf-warn)]">
                We received <Money amount={ctx.unmatched.amount} /> from your in-game account that could not be added as
                credit, usually because it arrived before your account was linked. It is in the operator queue and will be
                applied to your balance once matched.{" "}
                <Link href="/link?from=ads" className="gf-link">
                  Check your link
                </Link>
              </p>
            </Card>
          )}

          {ctx.campaigns.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <FilterLink href="/ads" active={!filter}>
                All
              </FilterLink>
              {Object.entries(FILTERS).map(([k, f]) => (
                <FilterLink key={k} href={`/ads?show=${k}`} active={show === k}>
                  {f.label}
                </FilterLink>
              ))}
            </div>
          )}

          {ctx.campaigns.length === 0 ? (
            <EmptyState
              title="No campaigns yet"
              hint="Set a budget, pick your placements, upload a banner, and submit it for review. It runs once approved."
              action={
                <Link href="/ads/new" className="gf-btn gf-btn-primary gf-btn-sm">
                  Create your first campaign
                </Link>
              }
            />
          ) : visible.length === 0 ? (
            <EmptyState title={`No ${filter?.label.toLowerCase() ?? ""} campaigns`} />
          ) : (
            <ul className="flex flex-col gap-3">
              {visible.map((c) => {
                const total = fromDb(c.totalBudget);
                const spent = fromDb(c.spentTotal);
                const avail = money(ctx.funding.available);
                const isFunded = ctx.fundedStates.includes(c.status);
                const remaining = total.minus(spent);
                const locked = isFunded && remaining.gt(0) ? remaining : money(0);
                const hasBanner = c.creatives.length > 0;
                const canSubmit = avail.gte(total);
                const shortBy = total.minus(avail);
                const stats = ctx.statsByCampaign[c.id] ?? { impressions: 0, clicks: 0 };
                return (
                  <li key={c.id} className="gf-card flex flex-col gap-3 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <Link href={`/ads/${c.id}`} className="gf-link font-medium">
                          {c.name}
                        </Link>
                        <span className="ml-2 text-xs text-[color:var(--gf-muted)]">on {c.publisher.name}</span>
                      </div>
                      <StatusBadge status={c.status} />
                    </div>
                    <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs text-[color:var(--gf-muted)] sm:grid-cols-4">
                      <Metric label="Max bid" value={<Money amount={String(c.maxBid)} />} />
                      <Metric
                        label="Spent / total"
                        value={
                          <>
                            <Money amount={spent.toFixed(2)} /> / <Money amount={total.toFixed(2)} />
                          </>
                        }
                      />
                      <Metric label="Banners" value={`${c.creatives.filter((x) => x.status === "APPROVED").length}/${c.creatives.length} approved`} />
                      <Metric label="Created" value={c.createdAt.toISOString().slice(0, 10)} />
                      <Metric label="Impressions" value={stats.impressions.toLocaleString()} />
                      <Metric label="Clicks" value={stats.clicks.toLocaleString()} />
                      <Metric
                        label="CTR"
                        value={stats.impressions > 0 ? `${((stats.clicks / stats.impressions) * 100).toFixed(1)}%` : "-"}
                      />
                    </div>
                    {c.status === "PENDING_REVIEW" && (
                      <p className="text-[11px] text-[color:var(--gf-muted)]">
                        In review for {since(c.updatedAt)}. Usually reviewed within a day.
                      </p>
                    )}
                    {locked.gt(0) && (
                      <p className="text-[11px] text-[color:var(--gf-muted)]">
                        <Money amount={locked.toFixed(2)} /> of your balance is locked for this campaign until it finishes
                        or you close it.
                      </p>
                    )}
                    {c.holdReason && (
                      <p className="text-xs text-[color:var(--gf-danger)]">
                        {c.status === "REJECTED" ? "Rejected: " : "On hold: "}
                        {c.holdReason}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {c.status !== "COMPLETED" && (
                        <Link href={`/ads/${c.id}/edit`} className="gf-btn gf-btn-sm">
                          Edit
                        </Link>
                      )}
                      {(c.status === "DRAFT" || c.status === "REJECTED") &&
                        (!hasBanner ? (
                          <span className="gf-badge gf-badge-warn">Upload a banner to submit</span>
                        ) : canSubmit ? (
                          <SubmitCampaignForm id={c.id} />
                        ) : (
                          <span className="gf-badge gf-badge-warn">{`Add $${formatMoney(shortBy)} credit to submit`}</span>
                        ))}
                      {c.status === "ACTIVE" && <PauseCampaignForm id={c.id} pause />}
                      {c.status === "PAUSED" && !c.adminHold && <PauseCampaignForm id={c.id} pause={false} />}
                      {c.status === "DRAFT" ? (
                        <DeleteCampaignForm id={c.id} name={c.name} className="ml-auto" />
                      ) : (
                        c.status !== "COMPLETED" && (
                          <CloseCampaignForm
                            id={c.id}
                            className="ml-auto"
                            confirm={
                              locked.gt(0)
                                ? `Close "${c.name}"? It stops running and $${formatMoney(locked)} of locked budget is released back to your balance.`
                                : `Close "${c.name}"? It will stop running.`
                            }
                          />
                        )
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </PageShell>
  );
}

function FilterLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={active ? "font-medium text-[color:var(--gf-primary)]" : "text-[color:var(--gf-muted)] hover:text-[color:var(--gf-text)]"}
    >
      {children}
    </Link>
  );
}

function Metric({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-[color:var(--gf-muted)]">{label}</div>
      <div className="mt-0.5 font-medium text-[color:var(--gf-text)]">{value}</div>
    </div>
  );
}
