import Link from "next/link";
import type { ReactNode } from "react";
import { PubStatusBadge } from "@/components/status-badge";
import { Emoji } from "@/components/emoji";

export type PubDashTab = "overview" | "posts" | "audience" | "settings";

const TABS: { key: PubDashTab; label: string; path: string }[] = [
  { key: "overview", label: "Overview", path: "" },
  { key: "posts", label: "Posts", path: "/posts" },
  { key: "audience", label: "Audience", path: "/audience" },
  { key: "settings", label: "Settings", path: "/settings" },
];

/**
 * Shared chrome for the publication office (/dashboard/[pub]*): title, status,
 * counts, the Write button, and the tab nav. Each tab page loads its own data.
 */
export function PubDashShell({
  slug,
  title,
  status,
  subscriberCount,
  followerCount,
  publishedCount,
  active,
  children,
}: {
  slug: string;
  title: string;
  status: string;
  subscriberCount: number;
  followerCount: number;
  publishedCount: number;
  active: PubDashTab;
  children: ReactNode;
}) {
  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      <div className="space-y-2">
        <Link href="/dashboard" className="gf-link text-sm">
          ← Studio
        </Link>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-3xl font-extrabold">{title}</h1>
              <PubStatusBadge status={status} />
            </div>
            <p className="text-[var(--gf-muted)] mt-1 text-sm">
              {subscriberCount} subscribers · {followerCount} followers · {publishedCount} published
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <Link href={`/p/${slug}`} className="gf-link text-sm">
              View public page →
            </Link>
            <Link href={`/dashboard/${slug}/write`} className="gf-btn gf-btn-primary text-sm">
              <Emoji e="✍" /> Write
            </Link>
          </div>
        </div>
        <StatusNotice status={status} />
        <nav className="flex gap-1 border-b border-[var(--gf-border)] pt-1 overflow-x-auto" aria-label="Publication sections">
          {TABS.map((t) => (
            <Link
              key={t.key}
              href={`/dashboard/${slug}${t.path}`}
              aria-current={t.key === active ? "page" : undefined}
              className={
                t.key === active
                  ? "px-3 py-2 text-sm font-semibold border-b-2 border-[var(--gf-primary)] text-[var(--gf-text)] -mb-px whitespace-nowrap"
                  : "px-3 py-2 text-sm font-medium text-[var(--gf-muted)] hover:text-[var(--gf-text)] whitespace-nowrap"
              }
            >
              {t.label}
            </Link>
          ))}
        </nav>
      </div>
      {children}
    </div>
  );
}

/** A real banner for the states where the public page isn't live - a small
 *  badge undersold "your link 404s for readers right now". */
function StatusNotice({ status }: { status: string }) {
  if (status === "ACTIVE") return null;
  const text =
    status === "PENDING_REVIEW"
      ? "Not public yet: your page and posts 404 for readers until an admin approves the publication. You can write and save drafts now."
      : status === "PAUSED"
        ? "Paused: published posts stay readable, the buy options are hidden, and subscriptions are on hold."
        : status === "ARCHIVED"
          ? "Archived: nothing new can be published and subscriptions won't renew. Readers keep what they paid for."
          : status === "SUSPENDED"
            ? "Suspended by moderation: your page and posts are not being served."
            : null;
  if (!text) return null;
  return (
    <div className={`gf-inset px-4 py-3 text-sm ${status === "SUSPENDED" ? "border-l-4 border-l-[var(--gf-danger)]" : "border-l-4 border-l-[var(--gf-accent)]"}`}>
      {text}
    </div>
  );
}
