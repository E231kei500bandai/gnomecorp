import Link from "next/link";
import { sizedUpload } from "@/lib/cover";
import { clsx } from "clsx";
import { getPublicationLeaderboard, getLeaderboard, PUB_LEADER_METRICS, type PubLeaderMetric } from "@/lib/leaderboard";
import { AuthorName } from "@/components/author-name";
import { McHead } from "@/components/mc-head";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { Chip } from "@/components/chip";
import { EmptyState } from "@/components/empty-state";
import { Emoji } from "@/components/emoji";

export const metadata = { title: "Leaderboards" };

const MEDAL: Record<number, string> = { 1: "🥇", 2: "🥈", 3: "🥉" };
const VALID = new Set(PUB_LEADER_METRICS.map((m) => m.key));

export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ metric?: string; board?: string }>;
}) {
  const sp = await searchParams;
  const board = sp.board === "supporters" ? "supporters" : "publications";
  if (board === "supporters") return <SupporterBoard />;

  const metric: PubLeaderMetric = VALID.has(sp.metric as PubLeaderMetric) ? (sp.metric as PubLeaderMetric) : "views";
  const noun = PUB_LEADER_METRICS.find((m) => m.key === metric)!.noun;
  const entries = await getPublicationLeaderboard(metric, 100);
  const top3 = entries.slice(0, 3);
  const rest = entries.slice(3);

  return (
    <PageShell width="reading" className="space-y-6">
      <PageHeader title="Top publications" subtitle={`The publications on DemocracyCraft with the most ${noun}, all time.`} />

      <BoardTabs board="publications" />

      {/* Metric tabs */}
      <div className="flex flex-wrap gap-2">
        {PUB_LEADER_METRICS.map((m) => (
          <Chip key={m.key} active={m.key === metric} href={`/leaderboard?metric=${m.key}`} label={m.label} />
        ))}
      </div>

      {entries.length === 0 ? (
        <EmptyState>
          No {noun} yet.{" "}
          <Link href="/" className="gf-link">
            Discover publications →
          </Link>
        </EmptyState>
      ) : (
        <>
          <div className="grid sm:grid-cols-3 gap-3">
            {top3.map((e) => (
              <Link
                key={e.slug}
                href={`/p/${e.slug}`}
                className={clsx(
                  "gf-card p-4 text-center flex flex-col items-center gap-1 transition-shadow hover:shadow-md",
                  e.rank === 1 ? "ring-2 ring-[var(--gf-rank-gold)] sm:-translate-y-1" : "",
                )}
              >
                <div className="text-2xl leading-none"><Emoji e={MEDAL[e.rank]} /></div>
                <Logo logoUrl={e.logoUrl} size={48} />
                <div className="mt-1 font-bold gf-serif leading-snug line-clamp-2">{e.title}</div>
                <div className="text-xs text-[var(--gf-faint)]">
                  by <AuthorName name={e.ownerName} cosmetics={e.ownerCosmetics} />
                </div>
                <div className="text-lg font-extrabold text-[var(--gf-primary-dark)] tabular-nums mt-0.5">
                  {e.value.toLocaleString()}
                </div>
                <div className="text-xs text-[var(--gf-faint)]">{noun}</div>
                <div className="mt-1 text-[11px] text-[var(--gf-faint)] tabular-nums">
                  <Emoji e="👁" /> {e.views.toLocaleString()} · <Emoji e="♥" /> {e.likes.toLocaleString()} · <Emoji e="💬" /> {e.comments.toLocaleString()} · <Emoji e="📝" /> {e.posts}
                </div>
              </Link>
            ))}
          </div>

          {rest.length > 0 && (
            <div className="gf-card divide-y divide-[var(--gf-border)]">
              {rest.map((e) => (
                <Link key={e.slug} href={`/p/${e.slug}`} className="p-3 flex items-center gap-3 hover:bg-[var(--gf-surface-2)]">
                  <span className="w-7 text-center font-bold text-[var(--gf-faint)] tabular-nums shrink-0">{e.rank}</span>
                  <Logo logoUrl={e.logoUrl} size={28} />
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">{e.title}</div>
                    <div className="text-xs text-[var(--gf-faint)] truncate">
                      by <AuthorName name={e.ownerName} cosmetics={e.ownerCosmetics} /> · {n(e.posts, "post")} · {n(e.views, "view")} · {n(e.likes, "like")} · {n(e.comments, "comment")}
                    </div>
                  </div>
                  <span className="font-bold text-[var(--gf-primary-dark)] tabular-nums shrink-0">{e.value.toLocaleString()}</span>
                </Link>
              ))}
            </div>
          )}
        </>
      )}
    </PageShell>
  );
}

/** Publications / Top supporters board switch. */
function BoardTabs({ board }: { board: "publications" | "supporters" }) {
  return (
    <div className="flex gap-2">
      <Chip active={board === "publications"} href="/leaderboard" label="Publications" />
      <Chip active={board === "supporters"} href="/leaderboard?board=supporters" label="Top supporters" />
    </div>
  );
}

/** The supporter board: the library's "Supporter rank #N" finally points at a
 *  real page. Opt-out is respected in getLeaderboard (hideFromLeaderboard). */
async function SupporterBoard() {
  const entries = await getLeaderboard(100);
  const top3 = entries.slice(0, 3);
  const rest = entries.slice(3);

  return (
    <PageShell width="reading" className="space-y-6">
      <PageHeader
        title="Top supporters"
        subtitle={
          <>
            The readers who have supported writers the most, all time. Hide yourself from this board in{" "}
            <Link href="/settings" className="gf-link">
              Settings
            </Link>
            .
          </>
        }
      />

      <BoardTabs board="supporters" />

      {entries.length === 0 ? (
        <EmptyState>No supporters ranked yet.</EmptyState>
      ) : (
        <>
          <div className="grid sm:grid-cols-3 gap-3">
            {top3.map((e) => (
              <Link
                key={e.userId}
                href={`/u/${e.userId}`}
                className={clsx(
                  "gf-card p-4 text-center flex flex-col items-center gap-1 transition-shadow hover:shadow-md",
                  e.rank === 1 ? "ring-2 ring-[var(--gf-rank-gold)] sm:-translate-y-1" : "",
                )}
              >
                <div className="text-2xl leading-none"><Emoji e={MEDAL[e.rank]} /></div>
                <span className={clsx("inline-flex rounded", `gf-rank-ring gf-rank-${e.rank}`)}>
                  <McHead uuid={e.uuid} name={e.name} size={48} />
                </span>
                <div className="mt-1 font-bold leading-snug line-clamp-1">
                  <AuthorName
                    name={e.name}
                    rank={e.rank}
                    cosmetics={{ level: e.level, color: e.nameColor, effect: e.nameEffect, featuredBadgeId: e.featuredBadge?.id ?? null }}
                  />
                </div>
                <div className="text-lg font-extrabold text-[var(--gf-primary-dark)] tabular-nums mt-0.5">
                  ${e.totalSupported}
                </div>
                <div className="text-xs text-[var(--gf-faint)]">supported · {n(e.purchaseCount, "purchase")}</div>
              </Link>
            ))}
          </div>

          {rest.length > 0 && (
            <div className="gf-card divide-y divide-[var(--gf-border)]">
              {rest.map((e) => (
                <Link key={e.userId} href={`/u/${e.userId}`} className="p-3 flex items-center gap-3 hover:bg-[var(--gf-surface-2)]">
                  <span className="w-7 text-center font-bold text-[var(--gf-faint)] tabular-nums shrink-0">{e.rank}</span>
                  <McHead uuid={e.uuid} name={e.name} size={28} />
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold truncate">
                      <AuthorName
                        name={e.name}
                        cosmetics={{ level: e.level, color: e.nameColor, effect: e.nameEffect, featuredBadgeId: e.featuredBadge?.id ?? null }}
                      />
                    </div>
                    <div className="text-xs text-[var(--gf-faint)]">
                      level {e.level} · {n(e.purchaseCount, "purchase")}
                    </div>
                  </div>
                  <span className="font-bold text-[var(--gf-primary-dark)] tabular-nums shrink-0">${e.totalSupported}</span>
                </Link>
              ))}
            </div>
          )}
        </>
      )}
    </PageShell>
  );
}

/** "1 post", "2 posts": counts read as words, so they pluralize like words. */
function n(count: number, word: string): string {
  return `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
}

function Logo({ logoUrl, size }: { logoUrl: string | null; size: number }) {
  if (logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={sizedUpload(logoUrl, 320)} alt="" loading="lazy" decoding="async" className="rounded-lg object-cover border border-[var(--gf-border)] shrink-0" style={{ width: size, height: size }} />;
  }
  return (
    <span
      className="rounded-lg bg-[var(--gf-surface-2)] border border-[var(--gf-border)] flex items-center justify-center shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.5 }}
      aria-hidden
    >
      <Emoji e="🍄" />
    </span>
  );
}
