import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { clsx } from "clsx";
import { requireUser } from "@/lib/auth";
import { getCampaignManageData, type CampaignManageData, type ManageBacker } from "@/lib/campaigns";
import { listCampaignApiKeys, type ApiKeyRow } from "@/lib/campaign-api";
import { setRewardFulfilledAction } from "@/lib/actions/campaigns";
import { CreateApiKeyForm, RevokeApiKeyButton } from "@/components/forms/api-key-form";
import { formatMoney } from "@/lib/money";
import { ProgressBar } from "@/components/progress-bar";
import { McHead } from "@/components/mc-head";
import { ContributorName } from "@/components/contributor-name";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { SubmitButton } from "@/components/submit-button";

export const metadata: Metadata = { title: "Manage campaign · GnomeFundMe" };
export const dynamic = "force-dynamic";

export default async function ManageCampaignPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ tab?: string; q?: string; tier?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const user = await requireUser();
  const data = await getCampaignManageData(slug, user.id);
  if (!data) notFound(); // missing, or not this user's campaign

  const tab = sp.tab === "rewards" ? "rewards" : sp.tab === "api" ? "api" : "backers";
  const apiKeys = tab === "api" ? await listCampaignApiKeys(data.id) : [];
  const q = (sp.q ?? "").trim();
  const tier = sp.tier?.trim() || "all";

  // Filter the donation list for the Backers tab (over the already-loaded set).
  let visible = data.backers;
  if (tier === "none") visible = visible.filter((b) => !b.rewardTierId);
  else if (tier !== "all") visible = visible.filter((b) => b.rewardTierId === tier);
  if (q) {
    const needle = q.toLowerCase();
    visible = visible.filter(
      (b) => b.name.toLowerCase().includes(needle) || (b.message?.toLowerCase().includes(needle) ?? false),
    );
  }

  const tierOptions = [
    { value: "all", label: "All donations" },
    { value: "none", label: "No reward" },
    ...data.tiers.map((t) => ({ value: t.id, label: `${t.title} ($${formatMoney(t.minAmount)}+)` })),
  ];

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      <div>
        <Link href="/dashboard" className="gf-link text-sm">
          ← Back to dashboard
        </Link>
        <div className="flex items-center gap-2 flex-wrap mt-2">
          <h1 className="text-3xl font-extrabold">{data.title}</h1>
          <StatusBadge status={data.status} />
        </div>
        <div className="text-sm text-[var(--gf-muted)] mt-1 flex flex-wrap gap-x-4">
          <Link href={`/c/${data.slug}`} className="gf-link">
            View public page
          </Link>
          <Link href={`/c/${data.slug}/edit`} className="gf-link">
            Edit campaign
          </Link>
        </div>
      </div>

      {data.status === "SUSPENDED" && (
        <div className="gf-card p-4 border border-[var(--gf-danger)]">
          <div className="font-bold text-[var(--gf-danger)]">This campaign has been suspended</div>
          <p className="text-sm text-[var(--gf-muted)] mt-1">
            It&apos;s hidden from the public and can&apos;t accept contributions.
            {data.suspendedReason?.trim() ? "" : " Contact a GnomeCorp administrator if you think this is a mistake."}
          </p>
          {data.suspendedReason?.trim() && (
            <div className="mt-2 gf-inset p-3">
              <div className="text-[0.6rem] font-semibold uppercase tracking-wide text-[var(--gf-faint)]">Reason</div>
              <p className="mt-1 text-sm text-[var(--gf-text)] whitespace-pre-wrap">{data.suspendedReason.trim()}</p>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard
          label="Backers"
          value={String(data.backerCount)}
          sub={`${data.contributionCount} donation${data.contributionCount === 1 ? "" : "s"}`}
        />
        <StatCard
          label="Raised (gross)"
          value={`$${formatMoney(data.raisedGross)}`}
          sub={data.goalAmount ? `of $${formatMoney(data.goalAmount)}` : "open-ended"}
        />
        <StatCard label="In escrow" value={`$${formatMoney(data.escrow)}`} sub="forwards to you automatically" />
        <StatCard
          label="Rewards"
          value={data.hasRewards ? `${data.rewardsDelivered}/${data.rewardClaims}` : "-"}
          sub={data.hasRewards ? "delivered" : "no tiers"}
        />
      </div>
      {data.pct != null && <ProgressBar pct={data.pct} />}

      <div className="flex gap-1 border-b border-[var(--gf-border)]">
        <TabLink href={`/dashboard/c/${data.slug}`} active={tab === "backers"} label="Backers" />
        <TabLink href={`/dashboard/c/${data.slug}?tab=rewards`} active={tab === "rewards"} label="Reward fulfillment" />
        <TabLink href={`/dashboard/c/${data.slug}?tab=api`} active={tab === "api"} label="API" />
      </div>

      {tab === "backers" ? (
        <BackersTab data={data} visible={visible} q={q} tier={tier} tierOptions={tierOptions} />
      ) : tab === "rewards" ? (
        <RewardsTab data={data} />
      ) : (
        <ApiTab data={data} keys={apiKeys} />
      )}
    </div>
  );
}

function BackersTab({
  data,
  visible,
  q,
  tier,
  tierOptions,
}: {
  data: CampaignManageData;
  visible: ManageBacker[];
  q: string;
  tier: string;
  tierOptions: { value: string; label: string }[];
}) {
  return (
    <div className="space-y-4">
      <form method="get" className="flex flex-wrap items-center gap-2">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search name or message"
          className="gf-input flex-1 min-w-[12rem]"
          autoComplete="off"
        />
        <AutoSubmitSelect name="tier" defaultValue={tier} aria-label="Filter by reward" options={tierOptions} className="gf-input w-auto" />
        <button type="submit" className="gf-btn gf-btn-ghost">
          Search
        </button>
        {(q || tier !== "all") && (
          <Link href={`/dashboard/c/${data.slug}`} className="gf-btn gf-btn-ghost">
            Reset
          </Link>
        )}
        <a href={`/dashboard/c/${data.slug}/export`} className="gf-btn gf-btn-ghost ml-auto" download>
          Export CSV
        </a>
      </form>

      {data.backers.length === 0 ? (
        <div className="gf-card p-10 text-center text-[var(--gf-muted)]">No donations yet.</div>
      ) : visible.length === 0 ? (
        <div className="gf-card p-10 text-center text-[var(--gf-muted)]">No backers match your filters.</div>
      ) : (
        <>
          <p className="text-xs text-[var(--gf-faint)]">
            Showing {visible.length} of {data.backers.length} donations
          </p>
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {visible.map((b) => (
              <BackerRow key={b.id} b={b} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function BackerRow({ b }: { b: ManageBacker }) {
  return (
    <div className={clsx("p-4 flex items-start justify-between gap-3", b.refunded && "opacity-60")}>
      <div className="flex items-start gap-3 min-w-0">
        <McHead uuid={b.uuid} name={b.name} size={36} />
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <ContributorName name={b.name} {...b.cosmetics} />
            {b.anonymous && (
              <span className="gf-badge" title="Gave anonymously, hidden on the public page">
                anon
              </span>
            )}
          </div>
          <div className="text-xs text-[var(--gf-faint)] flex flex-wrap gap-x-2">
            <span>{new Date(b.createdAt).toLocaleString()}</span>
            {b.rewardTitle && <span className="text-[var(--gf-primary-dark)]">· {b.rewardTitle}</span>}
            {b.rewardTitle &&
              (b.fulfilledAt ? (
                <span className="text-[var(--gf-primary-dark)]">· ✓ delivered</span>
              ) : (
                <span>· delivery pending</span>
              ))}
            {b.refunded && <span className="text-[var(--gf-danger)]">· refunded</span>}
          </div>
          {b.message && <p className="text-sm mt-1 text-[var(--gf-muted)] break-words">"{b.message}"</p>}
        </div>
      </div>
      <div className="text-right shrink-0">
        <div className={clsx("font-bold tabular-nums", b.refunded && "line-through text-[var(--gf-faint)]")}>
          ${formatMoney(b.gross)}
        </div>
        <div className="text-xs text-[var(--gf-muted)]">${formatMoney(b.net)} net</div>
      </div>
    </div>
  );
}

function RewardsTab({ data }: { data: CampaignManageData }) {
  if (!data.hasRewards) {
    return (
      <div className="gf-card p-10 text-center text-[var(--gf-muted)]">
        This campaign has no reward tiers.{" "}
        <Link href="/dashboard" className="gf-link">
          Add one from the dashboard →
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {data.tiers.map((t) => (
        <div key={t.id} className="gf-card p-5 space-y-3">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <div className="font-bold">
                {t.title} <span className="text-[var(--gf-primary-dark)]">${formatMoney(t.minAmount)}+</span>
              </div>
              <p className="text-xs text-[var(--gf-muted)]">{t.description}</p>
            </div>
            <div className="text-right text-sm shrink-0">
              <div className="font-semibold tabular-nums">
                {t.deliveredCount}/{t.activeClaims} delivered
              </div>
              <div className="text-xs text-[var(--gf-faint)]">
                {t.claimed} claimed{t.limit != null ? ` of ${t.limit}` : ""}
              </div>
            </div>
          </div>
          {t.backers.length === 0 ? (
            <p className="text-sm text-[var(--gf-faint)]">No claims yet.</p>
          ) : (
            <ul className="gf-inset divide-y divide-[var(--gf-border)]">
              {t.backers.map((b) => (
                <li key={b.id} className="p-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <McHead uuid={b.uuid} name={b.name} size={28} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <ContributorName name={b.name} {...b.cosmetics} />
                        {b.anonymous && (
                          <span className="gf-badge" title="Gave anonymously on the public page">
                            anon
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-[var(--gf-faint)]">
                        ${formatMoney(b.gross)} · {new Date(b.createdAt).toLocaleDateString()}
                        {!b.uuid && " · not linked"}
                      </div>
                    </div>
                  </div>
                  <FulfillToggle b={b} />
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function FulfillToggle({ b }: { b: ManageBacker }) {
  const delivered = b.fulfilledAt != null;
  return (
    <form action={setRewardFulfilledAction} className="shrink-0">
      <input type="hidden" name="contributionId" value={b.id} />
      <input type="hidden" name="deliver" value={delivered ? "false" : "true"} />
      <SubmitButton variant={delivered ? "plain" : "primary"} className="text-xs! px-2.5! py-1!">
        {delivered ? "✓ Delivered" : "Mark delivered"}
      </SubmitButton>
    </form>
  );
}

const ENDPOINT_REFERENCE = `GET  /api/v1/campaign
GET  /api/v1/backer?mc_uuid=<uuid> | ?discord_id=<id>
GET  /api/v1/backers
GET  /api/v1/contributions
POST /api/v1/contributions/<id>/fulfill

curl -H "Authorization: Bearer <key>" "https://gnomefundme.org/api/v1/backer?mc_uuid=<uuid>"`;

function ApiTab({ data, keys }: { data: CampaignManageData; keys: ApiKeyRow[] }) {
  return (
    <div className="space-y-4">
      <div className="gf-card p-5 space-y-3">
        <div className="flex items-center gap-2">
          <div className="font-bold">Keys</div>
          <span
            className="gf-badge cursor-help"
            title="A key reads this campaign's backers as shown on this page and marks rewards delivered. Scoped to this campaign. Discord IDs are accepted for lookups, never returned. 120 requests per minute."
          >
            ?
          </span>
        </div>
        <CreateApiKeyForm campaignId={data.id} />
        {keys.length > 0 && (
          <ul className="gf-inset divide-y divide-[var(--gf-border)]">
            {keys.map((k) => (
              <li key={k.id} className="p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm">{k.tokenId}</span>
                    {k.label && <span className="text-sm text-[var(--gf-muted)]">{k.label}</span>}
                    {k.status === "REVOKED" && <span className="gf-badge gf-badge-danger">revoked</span>}
                  </div>
                  <div className="text-xs text-[var(--gf-faint)]">
                    created {new Date(k.createdAt).toLocaleDateString()} ·{" "}
                    {k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleString()}` : "never used"}
                  </div>
                </div>
                {k.status === "ACTIVE" && <RevokeApiKeyButton keyId={k.id} />}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="gf-card p-5 space-y-2">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="font-bold">Endpoints</div>
          <Link href="/developers" className="gf-link text-sm">
            Full reference
          </Link>
          <a href="/api/v1/openapi.json" className="gf-link text-sm">
            OpenAPI spec
          </a>
        </div>
        <pre className="gf-inset p-3 text-xs font-mono overflow-x-auto">{ENDPOINT_REFERENCE}</pre>
      </div>
    </div>
  );
}

function TabLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      className={clsx(
        "px-3 py-2 text-sm font-semibold border-b-2 -mb-px",
        active
          ? "border-[var(--gf-primary)] text-[var(--gf-text)]"
          : "border-transparent text-[var(--gf-muted)] hover:text-[var(--gf-text)]",
      )}
    >
      {label}
    </Link>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="gf-card p-4">
      <div className="gf-label">{label}</div>
      <div className="font-bold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-[var(--gf-faint)]">{sub}</div>}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "ACTIVE"
      ? "gf-badge-primary"
      : status === "SUSPENDED"
        ? "gf-badge-danger"
        : status === "PENDING_REVIEW"
          ? "gf-badge-gold"
          : "";
  return <span className={`gf-badge ${tone}`}>{status.replace("_", " ").toLowerCase()}</span>;
}
