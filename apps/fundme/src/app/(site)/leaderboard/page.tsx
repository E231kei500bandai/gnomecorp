import Link from "next/link";
import { clsx } from "clsx";
import { getLeaderboard } from "@/lib/leaderboard";
import { McHead } from "@/components/mc-head";
import { ContributorName } from "@/components/contributor-name";

export const metadata = { title: "Leaderboard · GnomeFundMe" };

const MEDAL: Record<number, string> = { 1: "🥇", 2: "🥈", 3: "🥉" };

export default async function LeaderboardPage() {
  const entries = await getLeaderboard(100);
  const top3 = entries.slice(0, 3);
  const rest = entries.slice(3);

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <div>
        <h1 className="text-3xl font-extrabold">Top contributors</h1>
      </div>

      {entries.length === 0 ? (
        <div className="gf-card p-10 text-center text-[var(--gf-muted)]">
          No contributions yet.{" "}
          <Link href="/" className="gf-link">
            Find a campaign →
          </Link>
        </div>
      ) : (
        <>
          <div className="grid sm:grid-cols-3 gap-3">
            {top3.map((e) => (
              <div
                key={e.userId}
                className={clsx(
                  "gf-card p-4 text-center flex flex-col items-center gap-1",
                  e.rank === 1 ? "ring-2 ring-[#d4af37] sm:-translate-y-1" : "",
                )}
              >
                <div className="text-2xl leading-none">{MEDAL[e.rank]}</div>
                <span className={clsx("shrink-0 inline-flex rounded mt-1", `gf-rank-ring gf-rank-${e.rank}`)}>
                  <McHead uuid={e.uuid} name={e.name} size={56} />
                </span>
                <div className="mt-1 font-semibold">
                  <ContributorName
                    name={e.name}
                    color={e.nameColor}
                    effect={e.nameEffect}
                    level={e.level}
                    featuredBadgeId={e.featuredBadge?.id ?? null}
                    showLevel
                  />
                </div>
                <div className="text-lg font-extrabold text-[var(--gf-primary-dark)] tabular-nums">${e.totalContributed}</div>
                <div className="text-xs text-[var(--gf-faint)]">{e.contributionCount} contributions</div>
              </div>
            ))}
          </div>

          {rest.length > 0 && (
            <div className="gf-card divide-y divide-[var(--gf-border)]">
              {rest.map((e) => (
                <div key={e.userId} className="p-3 flex items-center gap-3">
                  <span className="w-7 text-center font-bold text-[var(--gf-faint)] tabular-nums shrink-0">{e.rank}</span>
                  <McHead uuid={e.uuid} name={e.name} size={28} className="shrink-0" />
                  <div className="flex-1 min-w-0">
                    <ContributorName
                      name={e.name}
                      color={e.nameColor}
                      effect={e.nameEffect}
                      level={e.level}
                      featuredBadgeId={e.featuredBadge?.id ?? null}
                      showLevel
                    />
                  </div>
                  <span className="font-bold text-[var(--gf-primary-dark)] tabular-nums shrink-0">${e.totalContributed}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
