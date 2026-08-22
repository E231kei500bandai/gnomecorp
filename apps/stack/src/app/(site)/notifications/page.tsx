import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getNotifications, markRead, type NotificationView } from "@/lib/notifications";
import { LocalDate } from "@/components/local-date";
import { StatusPing } from "@/components/header-status";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Chip } from "@/components/chip";
import { Emoji } from "@/components/emoji";
import type { NotificationType } from "@/generated/prisma/client";

export const metadata = { title: "Notifications" };

const PAGE_SIZE = 30;

const ICON: Record<string, string> = {
  NEW_POST: "📰",
  NEW_SUBSCRIBER: "⭐",
  NEW_COMMENT: "💬",
  COMMENT_REPLY: "↩",
  INVITE_ACCEPTED: "🤝",
  PAYOUT_SENT: "💸",
  SUBSCRIPTION_PAST_DUE: "⏳",
  SUBSCRIPTION_EXPIRED: "🔕",
  TEAM_INVITE: "📨",
  POST_SUBMITTED: "📥",
  POST_REJECTED: "📝",
  NEW_SALE: "🪙",
  NEW_AWARD: "🎁",
  REPORT_FILED: "🚩",
  PASS_EXPIRED: "🎟️",
  PUBLICATION_STATUS: "📋",
};

// NEW_POST fan-out can drown the transactional notices; these groups keep
// money and team events findable.
const FILTERS: { key: string; label: string; types: NotificationType[] }[] = [
  { key: "posts", label: "Posts", types: ["NEW_POST", "PUBLICATION_STATUS"] },
  { key: "comments", label: "Comments", types: ["NEW_COMMENT", "COMMENT_REPLY"] },
  {
    key: "money",
    label: "Money",
    types: ["NEW_SALE", "NEW_AWARD", "NEW_SUBSCRIBER", "PAYOUT_SENT", "SUBSCRIPTION_PAST_DUE", "SUBSCRIPTION_EXPIRED", "PASS_EXPIRED"],
  },
  { key: "team", label: "Team", types: ["TEAM_INVITE", "INVITE_ACCEPTED", "POST_SUBMITTED", "POST_REJECTED", "REPORT_FILED"] },
];

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; filter?: string }>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? "1") || 1);
  const filter = FILTERS.find((f) => f.key === sp.filter);
  const { rows: notifications, hasMore } = await getNotifications(user.id, PAGE_SIZE, page, filter?.types);
  // Mark read only what's actually on screen (so the unread highlight still shows
  // this once), leaving unseen older pages unread and reachable.
  await markRead(
    user.id,
    notifications.filter((n) => !n.read).map((n) => n.id),
  );

  const href = (f: string | null, p: number) => {
    const qs = new URLSearchParams();
    if (f) qs.set("filter", f);
    if (p > 1) qs.set("page", String(p));
    const s = qs.toString();
    return s ? `/notifications?${s}` : "/notifications";
  };

  return (
    <PageShell width="reading" className="space-y-6">
      {/* The render above just marked this page's rows read; clear the bell now. */}
      <StatusPing />
      <PageHeader title="Notifications" />
      <div className="flex flex-wrap gap-2">
        <Chip active={!filter} href={href(null, 1)} label="All" />
        {FILTERS.map((f) => (
          <Chip key={f.key} active={filter?.key === f.key} href={href(f.key, 1)} label={f.label} />
        ))}
      </div>
      {notifications.length === 0 ? (
        <EmptyState>
          {page > 1 ? (
            <>
              Nothing this far back.{" "}
              <Link href={href(filter?.key ?? null, 1)} className="gf-link">
                Back to latest →
              </Link>
            </>
          ) : filter ? (
            `No ${filter.label.toLowerCase()} notifications yet.`
          ) : (
            "Nothing yet. When a publication you follow posts, someone subscribes, or your work gets a comment, it shows up here."
          )}
        </EmptyState>
      ) : (
        <ul className="gf-card divide-y divide-[var(--gf-border)]">
          {notifications.map((n) => (
            <NotificationRow key={n.id} n={n} />
          ))}
        </ul>
      )}
      {(hasMore || page > 1) && (
        <div className="flex items-center justify-between text-sm">
          {page > 1 ? (
            <Link href={href(filter?.key ?? null, page - 1)} className="gf-link">
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          {hasMore && (
            <Link href={href(filter?.key ?? null, page + 1)} className="gf-link">
              Older →
            </Link>
          )}
        </div>
      )}
    </PageShell>
  );
}

function NotificationRow({ n }: { n: NotificationView }) {
  const inner = (
    <div className={`flex gap-3 p-4 ${n.read ? "" : "bg-[var(--gf-surface-2)]"}`}>
      <span className="text-xl leading-none shrink-0" aria-hidden>
        <Emoji e={ICON[n.type] ?? "🔔"} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-semibold leading-snug">{n.title}</div>
        {n.body && <div className="text-sm text-[var(--gf-muted)] line-clamp-2 mt-0.5">{n.body}</div>}
        <div className="text-xs text-[var(--gf-faint)] mt-1">
          <LocalDate iso={n.createdAt} format="datetime" />
        </div>
      </div>
      {!n.read && <span className="w-2 h-2 rounded-full bg-[var(--gf-unread)] shrink-0 mt-2" aria-label="unread" />}
    </div>
  );
  return (
    <li>
      {n.href ? (
        <Link href={n.href} className="block hover:bg-[var(--gf-surface-2)] transition-colors">
          {inner}
        </Link>
      ) : (
        inner
      )}
    </li>
  );
}
