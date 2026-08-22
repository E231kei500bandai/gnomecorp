import Link from "next/link";
import { clsx } from "clsx";
import { requireUser } from "@/lib/auth";
import { getMyContributions } from "@/lib/campaigns";
import { getContributorProfile } from "@/lib/stats";
import { formatMoney } from "@/lib/money";
import { BADGES } from "@/lib/badges";
import { NAME_COLORS, NAME_EFFECTS } from "@/lib/cosmetics";
import { McHead } from "@/components/mc-head";
import { ContributorName } from "@/components/contributor-name";

export const metadata = { title: "My giving · GnomeFundMe" };

export default async function MyContributionsPage() {
  const user = await requireUser();
  const [profile, contributions] = await Promise.all([getContributorProfile(user.id), getMyContributions(user.id)]);

  const earned = new Set(profile.badges.map((b) => b.id));
  const ranked = profile.rank != null && profile.rank <= 3;
  const nextUnlock = [...NAME_COLORS, ...NAME_EFFECTS]
    .filter((c) => c.unlockLevel > profile.level)
    .sort((a, b) => a.unlockLevel - b.unlockLevel)[0];

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="text-3xl font-extrabold">My giving</h1>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/leaderboard" className="gf-link">
            Leaderboard
          </Link>
          <Link href="/dashboard" className="gf-link">
            Creator dashboard →
          </Link>
        </div>
      </div>

      {/* Profile / level header */}
      <div className="gf-card p-5 sm:p-6">
        <div className="flex items-start gap-4 flex-wrap">
          <span className={clsx("shrink-0 inline-flex rounded", ranked ? `gf-rank-ring gf-rank-${profile.rank}` : "")}>
            <McHead uuid={profile.uuid} name={profile.name} size={64} />
          </span>
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="text-2xl font-extrabold">
              <ContributorName name={profile.name} rank={profile.rank ?? undefined} showLevel {...profile.cosmetics} />
            </div>
            {profile.bio && <p className="text-sm text-[var(--gf-muted)]">{profile.bio}</p>}
            <div className="pt-1">
              <div className="flex items-center justify-between text-xs text-[var(--gf-faint)] mb-1">
                <span>
                  Level {profile.level}
                  {profile.progress.isMax ? " · max" : ""}
                </span>
                <span className="tabular-nums">
                  {profile.progress.isMax ? `${profile.xp} XP` : `${profile.progress.intoLevel} / ${profile.progress.neededForNext} XP`}
                </span>
              </div>
              <div className="gf-progress">
                <div className="gf-progress-bar" style={{ width: `${profile.progress.pct}%` }} />
              </div>
              {!profile.progress.isMax && nextUnlock && (
                <p className="text-xs text-[var(--gf-faint)] mt-1">
                  Next unlock: <span className="font-semibold">{nextUnlock.name}</span> at level {nextUnlock.unlockLevel}
                </p>
              )}
            </div>
          </div>
          <Link href="/settings" className="gf-btn gf-btn-ghost text-sm">
            Customize
          </Link>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat label="Given (net)" value={`$${formatMoney(profile.totalContributed)}`} />
        <Stat label="All-time rank" value={profile.rank ? `#${profile.rank}` : "Unranked"} href="/leaderboard" />
        <Stat label="Campaigns backed" value={String(profile.campaignsBacked)} />
        <Stat label="Contributions" value={String(profile.contributionCount)} />
      </div>

      {/* Badges */}
      <div className="gf-card p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-lg">Badges</h2>
          <span className="text-sm text-[var(--gf-muted)]">
            {profile.badges.length} / {BADGES.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {BADGES.map((b) => (
            <span
              key={b.id}
              title={b.description}
              className={clsx("gf-inset px-3 py-1.5 text-sm flex items-center gap-1", earned.has(b.id) ? "" : "opacity-40")}
            >
              <span aria-hidden>{b.icon}</span> {b.name}
            </span>
          ))}
        </div>
      </div>

      {/* Contributions list */}
      <div>
        <h2 className="font-bold text-lg mb-3">Your contributions</h2>
        {contributions.length === 0 ? (
          <div className="gf-card p-10 text-center text-[var(--gf-muted)]">
            You haven&apos;t contributed yet.{" "}
            <Link href="/" className="gf-link">
              Find a campaign →
            </Link>
          </div>
        ) : (
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {contributions.map((c) => (
              <div key={c.id} className="p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <Link href={`/c/${c.campaignSlug}`} className="font-semibold hover:underline">
                    {c.campaignTitle}
                  </Link>
                  <div className="text-xs text-[var(--gf-faint)] flex flex-wrap gap-x-2">
                    <span>{new Date(c.createdAt).toLocaleDateString()}</span>
                    {c.rewardTitle && <span className="text-[var(--gf-primary-dark)]">· {c.rewardTitle}</span>}
                    {c.refunded && <span className="text-[var(--gf-danger)]">· refunded</span>}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={clsx("font-bold tabular-nums", c.refunded ? "line-through text-[var(--gf-faint)]" : "")}>
                    ${formatMoney(c.gross)}
                  </div>
                  <div className="text-xs text-[var(--gf-muted)]">${formatMoney(c.net)} to campaign</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, href }: { label: string; value: string; href?: string }) {
  const inner = (
    <div className="gf-card p-4 h-full">
      <div className="gf-label">{label}</div>
      <div className="font-bold tabular-nums">{value}</div>
    </div>
  );
  return href ? (
    <Link href={href} className="block transition-shadow hover:shadow-md">
      {inner}
    </Link>
  ) : (
    inner
  );
}
