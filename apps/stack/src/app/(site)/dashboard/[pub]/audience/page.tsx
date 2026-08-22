import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getPublicationForEdit, getMyPublications } from "@/lib/publications";
import { getPublicationSubscribers, getAudienceAnalytics, getEndedSubscriptions } from "@/lib/creator-stats";
import { getPublicationAnalytics } from "@/lib/analytics";
import { formatMoney } from "@/lib/money";
import { LocalDate } from "@/components/local-date";
import { PubDashShell } from "@/components/dashboard/pub-shell";
import { CompPassForm } from "@/components/forms/comp-pass-form";
import { Stat } from "@/components/stat";
import { EmptyState } from "@/components/empty-state";
import Link from "next/link";

export async function generateMetadata({ params }: { params: Promise<{ pub: string }> }): Promise<Metadata> {
  const { pub } = await params;
  return { title: `Audience · ${pub}` };
}

/** Who reads and pays: subscribers, growth AND churn, plus creator comps. */
export default async function PublicationAudiencePage({ params }: { params: Promise<{ pub: string }> }) {
  const { pub } = await params;
  const user = await requireUser();
  const edit = await getPublicationForEdit(pub, user.id);
  if (!edit) notFound();

  const [mine, subscribers, audience, churn, analytics] = await Promise.all([
    getMyPublications(user.id),
    getPublicationSubscribers(edit.id),
    getAudienceAnalytics(edit.id),
    getEndedSubscriptions(edit.id),
    getPublicationAnalytics(edit.id),
  ]);
  const data = mine.find((p) => p.id === edit.id);
  if (!data) notFound();
  const maxWeekly = Math.max(1, ...audience.weekly.map((w) => w.subscribers));
  const maxViews = Math.max(1, ...analytics.series.views);

  return (
    <PubDashShell
      slug={edit.slug}
      title={data.title}
      status={edit.status}
      subscriberCount={data.subscriberCount}
      followerCount={data.followerCount}
      publishedCount={data.postCount}
      active="audience"
    >
      {/* Growth + losses side by side: joins-only charts let a shrinking
          publication read as growth. */}
      <section className="gf-card p-5 space-y-4">
        <div>
          <div className="gf-label mb-2">New subscribers, last 12 weeks · {audience.newSubs12w} joined</div>
          <div className="flex items-end gap-1 h-24">
            {audience.weekly.map((w) => (
              <div key={w.weeksAgo} className="flex-1 flex flex-col justify-end" title={`${w.weeksAgo}w ago: ${w.subscribers}`}>
                <div
                  className="w-full rounded-t bg-[var(--gf-primary)]"
                  style={{ height: `${Math.round((w.subscribers / maxWeekly) * 100)}%`, minHeight: w.subscribers > 0 ? "3px" : "0" }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-[var(--gf-faint)] mt-1">
            <span>12 weeks ago</span>
            <span>this week</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Stat variant="inset" label="Followers (free)" value={data.followerCount.toLocaleString()} />
          <Stat variant="inset" label="Subscribers (paid)" value={data.subscriberCount.toLocaleString()} />
        </div>
      </section>

      {/* Views over time: the reach side of the audience, total (not just signed-in). */}
      <section className="gf-card p-5 space-y-4">
        <div className="gf-label">Views, last 30 days</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat variant="inset" label="Views (7d)" value={analytics.window.views7d.toLocaleString()} accent />
          <Stat variant="inset" label="Views (30d)" value={analytics.window.views30d.toLocaleString()} />
          <Stat variant="inset" label="Likes (30d)" value={analytics.window.likes30d.toLocaleString()} />
          <Stat variant="inset" label="Comments (30d)" value={analytics.window.comments30d.toLocaleString()} />
        </div>
        <div>
          <div className="gf-label mb-2">Views per day</div>
          <div className="flex items-end gap-px h-24">
            {analytics.series.views.map((v, i) => (
              <div key={analytics.series.axis[i]} className="flex-1 flex flex-col justify-end" title={`${analytics.series.axis[i]}: ${v.toLocaleString()} views`}>
                <div
                  className="w-full rounded-t bg-[var(--gf-primary)]"
                  style={{ height: `${Math.round((v / maxViews) * 100)}%`, minHeight: v > 0 ? "3px" : "0" }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-[var(--gf-faint)] mt-1">
            <span>30 days ago</span>
            <span>today</span>
          </div>
        </div>
      </section>

      {/* Subscribers */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-bold text-lg">
            Subscribers ({data.subscriberCount})
            {subscribers.length < data.subscriberCount && (
              <span className="text-sm font-normal text-[var(--gf-faint)]"> · first {subscribers.length} shown</span>
            )}
          </h2>
          <a href={`/dashboard/${edit.slug}/export`} className="gf-link text-sm">
            Download CSV
          </a>
        </div>
        {subscribers.length === 0 ? (
          <EmptyState className="text-sm">No paid subscribers yet.</EmptyState>
        ) : (
          <div className="gf-card divide-y divide-[var(--gf-border)] max-h-96 overflow-auto">
            {subscribers.map((s, i) => (
              <div key={i} className="p-3 flex items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium truncate">{s.name}</span>
                  {s.status === "PAST_DUE" && <span className="gf-badge gf-badge-danger text-xs">past due</span>}
                </div>
                <div className="text-xs text-[var(--gf-faint)] shrink-0 text-right tabular-nums">
                  {s.tierName} · ${formatMoney(s.price)}/{s.interval === "WEEKLY" ? "wk" : "mo"} · since <LocalDate iso={s.since} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Churn */}
      {churn.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-bold text-lg">Recently ended subscriptions</h2>
          <div className="gf-card divide-y divide-[var(--gf-border)]">
            {churn.map((c, i) => (
              <div key={i} className="p-3 flex items-center justify-between gap-3 text-sm">
                <span className="font-medium truncate">{c.name}</span>
                <span className="text-xs text-[var(--gf-faint)] shrink-0">
                  {c.tierName} · ended <LocalDate iso={c.endedAt} />
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Top posts */}
      {audience.topPosts.length > 0 && (
        <section className="gf-card p-5 space-y-2">
          <div className="gf-label">Top posts by views</div>
          {audience.topPosts.map((p) => (
            <div key={p.slug} className="flex items-center justify-between gap-3 text-sm">
              <Link href={`/p/${edit.slug}/${p.slug}`} className="truncate hover:underline">
                {p.title}
              </Link>
              <span className="text-xs text-[var(--gf-faint)] tabular-nums shrink-0">
                {p.views.toLocaleString()} views · {p.uniqueReads.toLocaleString()} readers
              </span>
            </div>
          ))}
        </section>
      )}

      {/* Comps */}
      <section className="gf-card p-5 space-y-3">
        <div>
          <h2 className="font-bold text-lg">Comp a reader</h2>
          <p className="text-sm text-[var(--gf-muted)]">
            Grant free full access for a set number of days (a contest winner, a quoted source). No money moves.
          </p>
        </div>
        <CompPassForm publicationId={edit.id} />
      </section>
    </PubDashShell>
  );
}
