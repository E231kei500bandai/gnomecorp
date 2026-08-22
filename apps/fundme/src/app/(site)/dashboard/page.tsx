import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getMyCampaigns } from "@/lib/campaigns";
import { getMyStats } from "@/lib/stats";
import { formatMoney } from "@/lib/money";
import { ProgressBar } from "@/components/progress-bar";
import { PayoutForm } from "@/components/forms/payout-form";
import { isPaymentsPaused } from "@/lib/site-settings";
import { CampaignUpdateForm } from "@/components/forms/campaign-update-form";
import { CampaignOwnerControls } from "@/components/forms/campaign-owner-controls";
import { AddRewardTierForm, DeleteRewardTierButton } from "@/components/forms/reward-tier-form";

export const metadata = { title: "Creator dashboard · GnomeFundMe" };

export default async function DashboardPage() {
  const user = await requireUser();
  const [campaigns, stats, paymentsPaused] = await Promise.all([
    getMyCampaigns(user.id),
    getMyStats(user.id),
    isPaymentsPaused(),
  ]);

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-3xl font-extrabold">Creator dashboard</h1>
        <Link href="/start" className="gf-btn gf-btn-primary">
          Start a campaign
        </Link>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard label="Campaigns" value={String(stats.campaignsCreated)} />
        <StatCard label="Raised (net)" value={`$${formatMoney(stats.raisedNet)}`} />
        <StatCard label="You gave" value={`$${formatMoney(stats.contributed)}`} />
        <StatCard label="Deposited / out" value={`$${formatMoney(stats.deposited)} / $${formatMoney(stats.withdrawn)}`} />
      </div>

      {campaigns.length === 0 ? (
        <div className="gf-card p-10 text-center text-[var(--gf-muted)]">
          You haven&apos;t started a campaign yet.{" "}
          <Link href="/start" className="gf-link">
            Start one →
          </Link>
        </div>
      ) : (
        <div className="space-y-5">
          {campaigns.map((c) => (
            <div key={c.id} className="gf-card p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Link href={`/c/${c.slug}`} className="font-bold text-lg hover:underline">
                      {c.title}
                    </Link>
                    <StatusBadge status={c.status} />
                    <Link href={`/dashboard/c/${c.slug}`} className="gf-link text-sm">
                      Manage backers
                    </Link>
                    <Link href={`/c/${c.slug}/edit`} className="gf-link text-sm">
                      Edit
                    </Link>
                  </div>
                  <div className="text-sm text-[var(--gf-muted)]">
                    <Link href={`/dashboard/c/${c.slug}`} className="hover:underline">
                      {c.contributorCount} backers
                    </Link>{" "}
                    · ${formatMoney(c.raisedGross)} raised
                    {c.goalAmount ? ` of $${formatMoney(c.goalAmount)}` : ""}
                    {Number(c.escrow) > 0 ? ` · $${formatMoney(c.escrow)} in escrow` : ""}
                  </div>
                </div>
                <CampaignOwnerControls campaignId={c.id} status={c.status} />
              </div>
              <ProgressBar pct={c.pct} />

              <div className="grid sm:grid-cols-2 gap-5">
                {Number(c.escrow) > 0 && (
                  <div>
                    <div className="gf-label">Escrow held</div>
                    <p className="text-xs text-[var(--gf-muted)] mb-2">
                      Contributions forward to your account automatically. Funds only wait here if your
                      payout destination needs fixing; you can pull them once it is set.
                    </p>
                    <PayoutForm campaignId={c.id} escrow={c.escrow} payoutName={null} disabled={paymentsPaused} />
                  </div>
                )}
                <div>
                  <div className="gf-label">Post an update</div>
                  <CampaignUpdateForm campaignId={c.id} />
                </div>
              </div>

              <div>
                <div className="gf-label">Reward tiers</div>
                {c.rewardTiers.length > 0 && (
                  <ul className="space-y-2 mb-3">
                    {c.rewardTiers.map((t) => (
                      <li key={t.id} className="gf-inset p-2.5 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold">
                            {t.title} <span className="text-[var(--gf-primary-dark)]">${formatMoney(t.minAmount)}+</span>
                          </div>
                          <p className="text-xs text-[var(--gf-muted)] truncate">{t.description}</p>
                          <div className="text-xs text-[var(--gf-faint)]">
                            {t.claimed} claimed{t.limit != null ? ` of ${t.limit}` : ""}
                          </div>
                        </div>
                        <DeleteRewardTierButton tierId={t.id} />
                      </li>
                    ))}
                  </ul>
                )}
                <AddRewardTierForm campaignId={c.id} />
              </div>
            </div>
          ))}
        </div>
      )}

      <Link
        href="/dashboard/contributions"
        className="gf-card p-5 flex items-center justify-between gap-3 transition-shadow hover:shadow-md"
      >
        <div>
          <div className="font-bold">My giving →</div>
          <div className="text-sm text-[var(--gf-muted)]">
            Your level, XP, badges, leaderboard rank, and contribution history.
          </div>
        </div>
        <span className="text-2xl" aria-hidden>
          🏅
        </span>
      </Link>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="gf-card p-4">
      <div className="gf-label">{label}</div>
      <div className="font-bold tabular-nums">{value}</div>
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
