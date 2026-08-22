import Link from "next/link";
import { clsx } from "clsx";
import { requireUser } from "@/lib/auth";
import { getMySubscriptions, getMyPasses, getMyUnlocks } from "@/lib/subscriptions";
import { getMyFollowing, getMySaved, getMyHistory, getMyLiked, type ReaderPostRow } from "@/lib/reader";
import { getSupporterProfile } from "@/lib/stats";
import { formatMoney } from "@/lib/money";
import { sizedUpload } from "@/lib/cover";
import { McHead } from "@/components/mc-head";
import { AuthorName } from "@/components/author-name";
import { LocalDate } from "@/components/local-date";
import { SubmitButton } from "@/components/submit-button";
import { FollowButton } from "@/components/forms/follow-button";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { PostRow } from "@/components/post-row";
import { SubStatusBadge } from "@/components/status-badge";
import { Emoji } from "@/components/emoji";
import { cancelSubscriptionAction, resumeSubscriptionAction } from "@/lib/actions/subscriptions";

export const metadata = { title: "Your library" };

export default async function LibraryPage() {
  const user = await requireUser();
  const [profile, subscriptionsRaw, passes, unlocks, following, saved, history, liked] = await Promise.all([
    getSupporterProfile(user.id),
    getMySubscriptions(user.id),
    getMyPasses(user.id),
    getMyUnlocks(user.id),
    getMyFollowing(user.id),
    getMySaved(user.id),
    getMyHistory(user.id),
    getMyLiked(user.id),
  ]);

  // PAST_DUE first: those need a wallet top-up before access lapses.
  const subscriptions = [...subscriptionsRaw].sort(
    (a, b) => Number(b.status === "PAST_DUE") - Number(a.status === "PAST_DUE"),
  );
  const ranked = profile.rank != null && profile.rank <= 3;

  return (
    <PageShell width="reading" className="space-y-6">
      <PageHeader
        title="Your library"
        subtitle="Everything you subscribe to, follow, save, and have unlocked."
        action={
          <>
            <Link href="/inbox" className="gf-link text-sm">
              Inbox
            </Link>
            <Link href="/dashboard" className="gf-link text-sm">
              Studio →
            </Link>
          </>
        }
      />

      {/* Slim profile strip: the full XP/badge wall lives in /settings. */}
      <div className="gf-card p-4 flex items-center gap-4 flex-wrap">
        <span className={clsx("shrink-0 inline-flex rounded", ranked ? `gf-rank-ring gf-rank-${profile.rank}` : "")}>
          <McHead uuid={profile.uuid} name={profile.name} size={40} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-extrabold">
            <AuthorName name={profile.name} rank={profile.rank ?? undefined} showLevel cosmetics={profile.cosmetics} />
          </div>
          <div className="text-xs text-[var(--gf-faint)]">
            ${formatMoney(profile.totalSupported)} supported ·{" "}
            <Link href="/leaderboard?board=supporters" className="hover:underline">
              {profile.rank ? `#${profile.rank} supporter` : "unranked"}
            </Link>{" "}
            · {profile.badges.length} badge{profile.badges.length === 1 ? "" : "s"}
          </div>
        </div>
        <div className="w-36 shrink-0 hidden sm:block">
          <div className="flex items-center justify-between text-[11px] text-[var(--gf-faint)] mb-1">
            <span>Level {profile.level}</span>
            <span className="tabular-nums">{profile.progress.isMax ? "max" : `${profile.progress.intoLevel}/${profile.progress.neededForNext}`}</span>
          </div>
          <div className="gf-progress">
            <div className="gf-progress-bar" style={{ width: `${profile.progress.pct}%` }} />
          </div>
        </div>
        <Link href="/settings" className="gf-btn gf-btn-ghost text-sm">
          Customize
        </Link>
      </div>

      {/* Subscriptions */}
      <section className="space-y-3">
        <h2 className="font-bold text-lg">Subscriptions</h2>
        {subscriptions.length === 0 ? (
          <EmptyState>
            You don&apos;t have any subscriptions yet.{" "}
            <Link href="/" className="gf-link">
              Find a publication →
            </Link>
          </EmptyState>
        ) : (
          <div className="space-y-3">
            {subscriptions.map((s) => (
              <SubscriptionRow key={s.id} sub={s} />
            ))}
          </div>
        )}
      </section>

      {/* Following: the inbox's source list, with the unfollow that previously
          required remembering the publication and visiting its page. */}
      <section className="space-y-3">
        <h2 className="font-bold text-lg">Following</h2>
        {following.length === 0 ? (
          <EmptyState>
            You aren&apos;t following any publications.{" "}
            <Link href="/?sort=most-subscribers" className="gf-link">
              Browse publications →
            </Link>
          </EmptyState>
        ) : (
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {following.map((f) => (
              <div key={f.publicationId} className="p-3 flex items-center gap-3">
                {f.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={sizedUpload(f.logoUrl, 320)} alt="" loading="lazy" decoding="async" className="w-8 h-8 rounded object-cover border border-[var(--gf-border)] shrink-0" />
                ) : (
                  <span className="w-8 h-8 rounded bg-[var(--gf-surface-2)] border border-[var(--gf-border)] flex items-center justify-center shrink-0" aria-hidden>
                    <Emoji e="🍄" />
                  </span>
                )}
                <div className="flex-1 min-w-0">
                  <Link href={`/p/${f.slug}`} className="font-semibold hover:underline truncate block">
                    {f.title}
                  </Link>
                  <span className="text-xs text-[var(--gf-faint)]">
                    since <LocalDate iso={f.followedAt} />
                    {f.status === "PAUSED" ? " · paused" : f.status === "ARCHIVED" ? " · archived" : ""}
                  </span>
                </div>
                <FollowButton publicationId={f.publicationId} slug={f.slug} following authed className="text-sm! px-3! py-1.5!" />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Passes */}
      {passes.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-bold text-lg">Passes</h2>
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {passes.map((p) => (
              <div key={p.id} className="p-3 flex items-center justify-between gap-3">
                <Link href={`/p/${p.publicationSlug}`} className="font-semibold hover:underline truncate">
                  {p.publicationTitle}
                </Link>
                <span className={clsx("text-sm tabular-nums", p.active ? "text-[var(--gf-primary-dark)]" : "text-[var(--gf-faint)]")}>
                  {p.active ? "Active until " : "Expired "}
                  <LocalDate iso={p.expiresAt} />
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Unlocks */}
      {unlocks.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-bold text-lg">Unlocked posts</h2>
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {unlocks.map((u) => (
              <div key={u.id} className="p-3 flex items-center justify-between gap-3">
                <Link href={`/p/${u.publicationSlug}/${u.postSlug}`} className="font-semibold hover:underline truncate">
                  {u.postTitle}
                </Link>
                <span className="text-xs text-[var(--gf-faint)] shrink-0">
                  <LocalDate iso={u.createdAt} />
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <PostListSection title="Saved" rows={saved} empty="Save posts with the 🔖 button on any article and they collect here." />
      <PostListSection title="Reading history" rows={history} />
      <PostListSection title="Liked" rows={liked} />
    </PageShell>
  );
}

/** A compact post list (Saved / History / Liked). Sections with no rows render
 *  only when they carry an explanatory empty state. */
function PostListSection({ title, rows, empty }: { title: string; rows: ReaderPostRow[]; empty?: string }) {
  if (rows.length === 0 && !empty) return null;
  return (
    <section className="space-y-3">
      <h2 className="font-bold text-lg">{title}</h2>
      {rows.length === 0 ? (
        <EmptyState className="text-sm">{empty}</EmptyState>
      ) : (
        <div className="gf-card divide-y divide-[var(--gf-border)]">
          {rows.map((r) => (
            <PostRow key={r.postId} href={`/p/${r.pubSlug}/${r.postSlug}`} title={r.title} context={r.publicationTitle} dateIso={r.at} />
          ))}
        </div>
      )}
    </section>
  );
}

function SubscriptionRow({
  sub,
}: {
  sub: {
    id: string;
    publicationSlug: string;
    publicationTitle: string;
    tierName: string;
    interval: string;
    priceAmount: string;
    status: string;
    autoRenew: boolean;
    currentPeriodEnd: string;
    graceEndsAt: string;
    pendingTierName: string | null;
    pendingInterval: string | null;
    pendingPriceAmount: string | null;
    charges: { id: string; gross: string; status: string; createdAt: string }[];
  };
}) {
  const periodEnd = <LocalDate iso={sub.currentPeriodEnd} />;
  const graceEnds = <LocalDate iso={sub.graceEndsAt} />;
  const intervalLabel = sub.interval === "WEEKLY" ? "wk" : "mo";
  const active = sub.status === "ACTIVE" || sub.status === "PAST_DUE";

  return (
    <div className="gf-card p-4 flex items-start justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Link href={`/p/${sub.publicationSlug}`} className="font-bold hover:underline truncate">
            {sub.publicationTitle}
          </Link>
          <SubStatusBadge status={sub.status} />
        </div>
        <div className="text-sm text-[var(--gf-muted)]">
          {sub.tierName} · <span className="tabular-nums">${formatMoney(sub.priceAmount)}/{intervalLabel}</span>
        </div>
        <div className="text-xs text-[var(--gf-faint)] mt-0.5">
          {sub.status === "PAST_DUE" ? (
            <span className="text-[var(--gf-danger)]">
              Renewal failed.{" "}
              <Link href="/wallet" className="gf-link">
                Add funds
              </Link>{" "}
              by {graceEnds} to keep access.
            </span>
          ) : active ? (
            sub.autoRenew ? (
              <>Renews {periodEnd}</>
            ) : (
              <>Ends {periodEnd} · auto-renew off</>
            )
          ) : (
            <>Ended {periodEnd}</>
          )}
        </div>
        {active && sub.pendingTierName && (
          <div className="text-xs text-[var(--gf-faint)] mt-0.5">
            Switches to {sub.pendingTierName}
            {sub.pendingPriceAmount ? ` ($${formatMoney(sub.pendingPriceAmount)}/${sub.pendingInterval === "WEEKLY" ? "wk" : "mo"})` : ""} at the
            next renewal.
          </div>
        )}
        {sub.charges.length > 0 && (
          <details className="mt-1">
            <summary className="text-xs gf-link cursor-pointer select-none">Billing history</summary>
            <ul className="mt-1 space-y-0.5 text-xs text-[var(--gf-faint)] tabular-nums">
              {sub.charges.map((c) => (
                <li key={c.id}>
                  <LocalDate iso={c.createdAt} /> · ${formatMoney(c.gross)} ·{" "}
                  {c.status === "PAID" ? "paid" : <span className="text-[var(--gf-danger)]">failed</span>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {active && (
        <div className="shrink-0">
          {sub.autoRenew ? (
            <form action={cancelSubscriptionAction}>
              <input type="hidden" name="subscriptionId" value={sub.id} />
              <SubmitButton variant="plain" className="text-sm!">
                Cancel renewal
              </SubmitButton>
            </form>
          ) : (
            <form action={resumeSubscriptionAction}>
              <input type="hidden" name="subscriptionId" value={sub.id} />
              <SubmitButton variant="primary" className="text-sm!">
                Resume auto-renew
              </SubmitButton>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

