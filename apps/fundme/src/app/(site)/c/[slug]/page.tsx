import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { clsx } from "clsx";
import { getCampaignBySlug } from "@/lib/campaigns";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { CampaignAdminBar } from "@/components/campaign-admin-bar";
import { getUserBalance } from "@/lib/ledger";
import { getTopContributorIds } from "@/lib/leaderboard";
import { coverImageStyle } from "@/lib/cover";
import { formatMoney, toMoneyString } from "@/lib/money";
import { ProgressBar } from "@/components/progress-bar";
import { McHead } from "@/components/mc-head";
import { ContributorName } from "@/components/contributor-name";
import { ContributeForm } from "@/components/forms/contribute-form";
import { CoverImage } from "@/components/cover-image";
import { MarkdownBody } from "@/components/markdown-body";
import { ReportCampaignForm } from "@/components/forms/report-campaign-form";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const c = await getCampaignBySlug(slug);
  if (!c) return { title: "Campaign not found · GnomeFundMe" };
  return { title: `${c.title} · GnomeFundMe`, description: c.summary };
}

function deadlineText(iso: string, ended: boolean): string {
  const d = new Date(iso);
  if (ended) return `Ended ${d.toLocaleDateString()}`;
  const days = Math.ceil((d.getTime() - Date.now()) / 86_400_000);
  if (days <= 0) return "Ends today";
  return days === 1 ? "1 day left" : `${days} days left`;
}

export default async function CampaignPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const c = await getCampaignBySlug(slug);
  if (!c) notFound();

  const user = await getCurrentUser();
  const isOwner = !!user && user.id === c.ownerId;
  const canSeeAsStaff = !!user && can(user.role, "campaigns", "read");
  const canModerate = !!user && can(user.role, "campaigns", "write");

  // Hide draft / pending-review / suspended campaigns from the public. Owners and
  // staff who can read campaigns still see them.
  const publiclyVisible = c.status === "ACTIVE" || c.status === "PAUSED" || c.status === "CLOSED";
  if (!publiclyVisible && !isOwner && !canSeeAsStaff) notFound();

  const [balance, topMap] = await Promise.all([
    user ? getUserBalance(user.id).then(toMoneyString) : Promise.resolve("0.00"),
    getTopContributorIds(),
  ]);
  const accepting = c.status === "ACTIVE" && !c.ended;
  const deadlineLabel = c.deadline ? deadlineText(c.deadline, c.ended) : null;

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 grid lg:grid-cols-3 gap-8">
      <div className="lg:col-span-2 space-y-6">
        <div>
          <span className="gf-badge gf-badge-primary">{c.category}</span>
          <h1 className="text-3xl font-extrabold mt-2">{c.title}</h1>
          <p className="text-[var(--gf-muted)] mt-1">{c.summary}</p>
        </div>

        {isOwner && c.status === "SUSPENDED" && (
          <div className="gf-card p-4 border border-[var(--gf-danger)]">
            <div className="font-bold text-[var(--gf-danger)]">This campaign has been suspended</div>
            <p className="text-sm text-[var(--gf-muted)] mt-1">
              It&apos;s hidden from the public and can&apos;t accept contributions.
              {c.suspendedReason?.trim() ? "" : " Contact a GnomeCorp administrator if you think this is a mistake."}
            </p>
            {c.suspendedReason?.trim() && (
              <div className="mt-2 gf-inset p-3">
                <div className="text-[0.6rem] font-semibold uppercase tracking-wide text-[var(--gf-faint)]">Reason</div>
                <p className="mt-1 text-sm text-[var(--gf-text)] whitespace-pre-wrap">{c.suspendedReason.trim()}</p>
              </div>
            )}
          </div>
        )}

        {canSeeAsStaff && (
          <CampaignAdminBar campaignId={c.id} status={c.status} featured={c.featured} canModerate={canModerate} />
        )}

        {(c.coverImageUrl || c.beneficiaryType !== "ACCOUNT") && (
          <div className="aspect-[16/9] rounded-xl overflow-hidden bg-[var(--gf-surface-2)] border border-[var(--gf-border)]">
            {c.coverImageUrl ? (
              <CoverImage
                src={c.coverImageUrl}
                width={1280}
                eager
                className="w-full h-full object-cover"
                style={coverImageStyle(c.coverPos)}
                fallbackClassName="w-full h-full flex items-center justify-center text-7xl opacity-30"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-7xl opacity-30">🍄</div>
            )}
          </div>
        )}

        <div className="gf-card p-6">
          <h2 className="font-bold text-lg mb-3">About this campaign</h2>
          <MarkdownBody markdown={c.story} />
        </div>

        {c.rewardTiers.length > 0 && (
          <div id="rewards" className="gf-card p-6 scroll-mt-20">
            <h2 className="font-bold text-lg mb-1">Rewards</h2>
            <p className="text-sm text-[var(--gf-muted)] mb-3">
              Contribute at or above a tier&apos;s amount and it&apos;s claimed automatically.
            </p>
            <div className="grid sm:grid-cols-2 gap-3">
              {c.rewardTiers.map((t) => (
                <div key={t.id} className={`gf-inset p-3 ${t.soldOut ? "opacity-60" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{t.title}</span>
                    <span className="font-bold text-[var(--gf-primary-dark)] tabular-nums">${formatMoney(t.minAmount)}+</span>
                  </div>
                  <p className="text-sm text-[var(--gf-muted)] mt-1 whitespace-pre-wrap">{t.description}</p>
                  {t.limit != null && (
                    <p className="text-xs text-[var(--gf-faint)] mt-1">
                      {t.soldOut ? "Sold out" : `${t.limit - t.claimed} of ${t.limit} left`}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {c.updates.length > 0 && (
          <div className="gf-card p-6 space-y-4">
            <h2 className="font-bold text-lg">Updates ({c.updates.length})</h2>
            {c.updates.map((u) => (
              <div key={u.id} className="border-l-2 border-[var(--gf-primary)] pl-3">
                {u.title && <div className="font-semibold">{u.title}</div>}
                <div className="text-xs text-[var(--gf-faint)]">{new Date(u.createdAt).toLocaleDateString()}</div>
                <MarkdownBody markdown={u.body} compact className="mt-1" />
              </div>
            ))}
          </div>
        )}

        <div className="gf-card p-6">
          <h2 className="font-bold text-lg mb-3">Backers ({c.contributorCount})</h2>
          {c.contributions.length === 0 ? (
            <p className="text-sm text-[var(--gf-muted)]">Be the first to contribute.</p>
          ) : (
            <ul className="space-y-3">
              {c.contributions.map((ct) => {
                const rank = ct.contributorId ? topMap[ct.contributorId] : undefined;
                const ranked = rank != null && rank <= 3;
                return (
                  <li key={ct.id} className="flex items-start gap-3">
                    <span className={clsx("shrink-0 inline-flex rounded", ranked ? `gf-rank-ring gf-rank-${rank}` : "")}>
                      {ct.uuid ? (
                        <McHead uuid={ct.uuid} name={ct.name} size={28} />
                      ) : (
                        <div className="w-7 h-7 rounded bg-[var(--gf-surface-2)] flex items-center justify-center text-sm">🍄</div>
                      )}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold flex items-center gap-1 flex-wrap">
                        <ContributorName name={ct.name} rank={rank} {...(ct.cosmetics ?? {})} />
                        <span className="font-normal text-[var(--gf-muted)] tabular-nums">· ${formatMoney(ct.gross)}</span>
                      </div>
                      {ct.message && <p className="text-sm font-normal text-[var(--gf-muted)]">{ct.message}</p>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {user && !isOwner && (
          <div className="flex justify-end">
            <ReportCampaignForm campaignId={c.id} />
          </div>
        )}
      </div>

      <aside className="space-y-5">
        <div className="gf-card p-6 space-y-4">
          <div>
            <div className="text-3xl font-extrabold text-[var(--gf-primary-dark)] tabular-nums">${formatMoney(c.raisedGross)}</div>
            <div className="text-sm text-[var(--gf-muted)]">
              {c.goalAmount ? <>raised of ${formatMoney(c.goalAmount)} goal</> : <>raised</>}
            </div>
          </div>
          <ProgressBar pct={c.pct} />
          <div className="flex items-center gap-x-4 gap-y-1 text-sm flex-wrap">
            <span>
              <span className="font-bold tabular-nums">{c.contributorCount}</span>{" "}
              <span className="text-[var(--gf-muted)]">{c.contributorCount === 1 ? "backer" : "backers"}</span>
            </span>
            {deadlineLabel && (
              <span className={c.ended ? "text-[var(--gf-danger)] font-medium" : "text-[var(--gf-muted)]"}>{deadlineLabel}</span>
            )}
          </div>
          {c.beneficiaryType === "OTHER" && c.payoutName && (
            <div className="text-xs text-[var(--gf-faint)]">Raising on behalf of {c.payoutName}</div>
          )}

          {accepting ? (
            user ? (
              <ContributeForm campaignId={c.id} balance={balance} tiers={c.rewardTiers} />
            ) : (
              <Link href="/signin" className="gf-btn gf-btn-primary w-full!">
                Sign in to contribute
              </Link>
            )
          ) : (
            <div className="gf-inset p-3 text-sm text-[var(--gf-muted)]">
              {c.ended ? "This campaign has ended." : "This campaign isn't accepting contributions right now."}
            </div>
          )}

          {isOwner && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <Link href={`/c/${c.slug}/edit`} className="gf-link">
                Edit campaign
              </Link>
              <Link href="/dashboard" className="gf-link">
                Manage →
              </Link>
            </div>
          )}
        </div>

        <div className="gf-card p-4 flex items-center gap-3">
          <span
            className={clsx(
              "shrink-0 inline-flex rounded",
              topMap[c.ownerId] && topMap[c.ownerId] <= 3 ? `gf-rank-ring gf-rank-${topMap[c.ownerId]}` : "",
            )}
          >
            {c.ownerUuid ? (
              <McHead uuid={c.ownerUuid} name={c.ownerName} size={36} />
            ) : (
              <div className="w-9 h-9 rounded bg-[var(--gf-surface-2)] flex items-center justify-center">🍄</div>
            )}
          </span>
          <div className="text-sm min-w-0">
            <div className="text-[var(--gf-faint)] text-xs">Organizer</div>
            <div className="font-semibold">
              <ContributorName name={c.ownerName} rank={topMap[c.ownerId]} showLevel {...c.ownerCosmetics} />
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
