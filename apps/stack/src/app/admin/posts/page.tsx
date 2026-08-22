import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getPostAdminList, POST_STATUSES, POST_MODERATIONS } from "@/lib/admin/posts";
import { getRecentViewsByPost } from "@/lib/analytics";
import { Section, Pill, Num, Pagination, statusTone, AdminEmpty } from "@/components/admin/ui";
import { selectOptions, filterState } from "@/lib/admin-format";
import { McHead } from "@/components/mc-head";
import { PostModerationForm } from "@/components/admin/moderation-forms";
import { Emoji } from "@/components/emoji";

export const dynamic = "force-dynamic";

export default async function AdminPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; moderation?: string; q?: string; page?: string }>;
}) {
  const me = await requireArea("posts");
  const canWrite = can(me.role, "posts", "write");
  const sp = await searchParams;
  const status = POST_STATUSES.includes(sp.status ?? "") ? sp.status : undefined;
  const moderation = POST_MODERATIONS.includes(sp.moderation ?? "") ? sp.moderation : undefined;
  const q = sp.q?.trim() || undefined;
  const page = Number(sp.page ?? "1") || 1;
  const { rows, total, totalPages } = await getPostAdminList({ status, moderation, q, page });
  const views30d = await getRecentViewsByPost(rows.map((r) => r.id), 30);

  return (
    <Section title="Posts" right={<span className="adm-faint text-xs">{total}</span>}>
      <form method="get" className="flex flex-wrap gap-2 mb-3">
        <input name="q" defaultValue={q} placeholder="title, slug, or publication" className="adm-input flex-1 min-w-[12rem]" autoComplete="off" />
        <select name="status" defaultValue={status ?? ""} className="adm-select">
          {selectOptions(POST_STATUSES, "All statuses", (s) => s.replace("_", " ").toLowerCase()).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select name="moderation" defaultValue={moderation ?? ""} className="adm-select">
          {selectOptions(POST_MODERATIONS, "Any moderation", (s) => s.toLowerCase()).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button type="submit" className="adm-btn">Filter</button>
        {(q || status || moderation) && (
          <Link href="/admin/posts" className="adm-btn">Reset</Link>
        )}
      </form>

      {rows.length === 0 ? (
        <AdminEmpty>No posts.</AdminEmpty>
      ) : (
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Post</th>
                <th>Author</th>
                <th>Status</th>
                <th>Moderation</th>
                <th className="num">Views 30d</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`/p/${p.publicationSlug}/${p.slug}`} className="adm-link flex items-center gap-1.5">
                      <span className="truncate max-w-[16rem]">{p.title}</span>
                      {p.aiFlagged && <span className="adm-neg text-[0.6rem]"><Emoji e="🤖" label="AI" /> AI</span>}
                    </Link>
                    <Link href={`/p/${p.publicationSlug}`} className="adm-faint text-[0.55rem] hover:underline">
                      {p.publicationTitle}
                    </Link>
                  </td>
                  <td>
                    <span className="flex items-center gap-1.5">
                      <McHead uuid={p.authorUuid} name={p.authorName} size={16} />
                      <span className="truncate max-w-[8rem]">{p.authorName}</span>
                    </span>
                  </td>
                  <td>
                    <Pill tone={statusTone(p.status)}>{p.status.replace("_", " ").toLowerCase()}</Pill>
                  </td>
                  <td>
                    {p.moderation !== "NONE" ? (
                      <Pill tone="neg">{p.moderation.toLowerCase()}</Pill>
                    ) : p.authorModerated ? (
                      <span className="adm-neg text-[0.55rem]">author hidden</span>
                    ) : p.ownerModerated ? (
                      <span className="adm-neg text-[0.55rem]">owner hidden</span>
                    ) : (
                      <span className="adm-faint text-[0.6rem]">-</span>
                    )}
                  </td>
                  <td className="num">
                    <Num value={views30d.get(p.id) ?? 0} />
                  </td>
                  <td>
                    {canWrite ? (
                      <PostModerationForm postId={p.id} moderation={p.moderation} />
                    ) : (
                      <span className="adm-faint text-xs">view only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-3">
          <Pagination page={page} totalPages={totalPages} basePath="/admin/posts" sp={filterState(sp, ["q", "status", "moderation"])} />
        </div>
      )}
    </Section>
  );
}
