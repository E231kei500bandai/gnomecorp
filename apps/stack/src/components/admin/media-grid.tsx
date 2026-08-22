import Link from "next/link";
import { Section, Pill, Pagination, AdminEmpty } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { RemoveCommentMediaForm, RemovePostMediaForm, DeleteCommentForm } from "@/components/admin/forms";
import { formatBytes } from "@/lib/media";
import { formatAdminDate } from "@/lib/admin-format";
import type { MediaModerationRow } from "@/lib/admin/media";

/** Card-grid moderation surface backing both /admin/comment-media and /admin/post-media. */
export function MediaModerationGrid({
  source,
  rows,
  total,
  page,
  totalPages,
  query,
  canWrite,
}: {
  source: "comment" | "post";
  rows: MediaModerationRow[];
  total: number;
  page: number;
  totalPages: number;
  query: { q?: string; kind?: string; status: string };
  canWrite: boolean;
}) {
  const isComment = source === "comment";
  const basePath = isComment ? "/admin/comment-media" : "/admin/post-media";
  const title = isComment ? "Comment media" : "Post media";
  const placeholder = isComment ? "author, comment, or post" : "author or post";
  const emptyNoun = isComment ? "comment media" : "post media";
  const filterSp = { q: query.q, kind: query.kind, status: query.status === "live" ? undefined : query.status };

  return (
    <Section title={title} right={<span className="adm-faint text-xs">{total}</span>}>
      <form method="get" className="mb-3 flex flex-wrap gap-2">
        <input name="q" defaultValue={query.q} placeholder={placeholder} className="adm-input min-w-[12rem] flex-1" autoComplete="off" />
        <select name="kind" defaultValue={query.kind ?? ""} className="adm-select">
          <option value="">All media</option>
          <option value="IMAGE">Images</option>
          <option value="VIDEO">Videos</option>
        </select>
        <select name="status" defaultValue={query.status} className="adm-select">
          <option value="live">Live</option>
          <option value="removed">Removed</option>
          <option value="all">All</option>
        </select>
        <button type="submit" className="adm-btn">
          Filter
        </button>
        {(query.q || query.kind || query.status !== "live") && (
          <Link href={basePath} className="adm-btn">
            Reset
          </Link>
        )}
      </form>

      {rows.length === 0 ? (
        <AdminEmpty>
          No {emptyNoun}
          {query.status === "live" ? " right now" : ""}.
        </AdminEmpty>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((m) => (
            <div key={m.id} className="adm-card flex flex-col overflow-hidden">
              <div className="flex aspect-video items-center justify-center bg-black">
                {m.kind === "VIDEO" ? (
                  <video src={m.url} controls preload="metadata" playsInline className="max-h-full max-w-full" />
                ) : (
                  <a href={m.url} target="_blank" rel="noopener noreferrer" className="flex h-full w-full items-center justify-center">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={m.url} alt="" className="max-h-full max-w-full object-contain" />
                  </a>
                )}
              </div>
              <div className="space-y-2 p-2.5">
                <div className="flex items-center gap-2 text-xs">
                  <Pill tone={m.kind === "VIDEO" ? "warn" : "neutral"}>{m.kind === "VIDEO" ? "video" : "image"}</Pill>
                  {m.removedAt && <Pill tone="neg">removed</Pill>}
                  {!isComment && m.postStatus && m.postStatus !== "PUBLISHED" && <Pill tone="neutral">{m.postStatus.toLowerCase()}</Pill>}
                  <span className="adm-faint">{formatBytes(m.bytes)}</span>
                  <span className="adm-faint ml-auto">{formatAdminDate(m.createdAt, "date")}</span>
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  <McHead uuid={m.authorUuid} name={m.authorName} size={16} />
                  <Link href={`/admin/players?view=${m.authorId}`} className="adm-link truncate">
                    {m.authorName}
                  </Link>
                </div>

                {isComment && m.commentBody && <p className="adm-dim line-clamp-2 break-words text-xs">{m.commentBody}</p>}

                <Link href={m.postHref} target="_blank" className="adm-faint block truncate text-[0.7rem] hover:underline">
                  on &quot;{m.postTitle}&quot;
                </Link>

                {canWrite ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {!m.removedAt &&
                      (isComment ? <RemoveCommentMediaForm mediaId={m.id} /> : <RemovePostMediaForm mediaId={m.id} />)}
                    {isComment && m.commentId && <DeleteCommentForm commentId={m.commentId} />}
                  </div>
                ) : (
                  <span className="adm-faint text-xs">view only</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-3">
          <Pagination page={page} totalPages={totalPages} basePath={basePath} sp={filterSp} />
        </div>
      )}
    </Section>
  );
}
