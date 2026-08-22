import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getPublicationAdminList, PUBLICATION_STATUSES } from "@/lib/admin/publications";
import { getRecentViewsByPublication } from "@/lib/analytics";
import { Section, Money, Num, Pill, Pagination, statusTone, AdminEmpty } from "@/components/admin/ui";
import { selectOptions, filterState } from "@/lib/admin-format";
import { McHead } from "@/components/mc-head";
import { PublicationActionForm } from "@/components/admin/forms";
import { Emoji } from "@/components/emoji";

export const dynamic = "force-dynamic";

export default async function AdminPublicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>;
}) {
  const me = await requireArea("publications");
  const canWrite = can(me.role, "publications", "write");
  const sp = await searchParams;
  const status = PUBLICATION_STATUSES.includes(sp.status ?? "") ? sp.status : undefined;
  const q = sp.q?.trim() || undefined;
  const page = Number(sp.page ?? "1") || 1;
  const { rows, total, totalPages } = await getPublicationAdminList({ status, q, page });
  const views30d = await getRecentViewsByPublication(rows.map((r) => r.id), 30);

  return (
    <Section title="Publications" right={<span className="adm-faint text-xs">{total}</span>}>
      <form method="get" className="flex flex-wrap gap-2 mb-3">
        <input name="q" defaultValue={q} placeholder="title or slug" className="adm-input flex-1 min-w-[12rem]" autoComplete="off" />
        <select name="status" defaultValue={status ?? ""} className="adm-select">
          {selectOptions(PUBLICATION_STATUSES, "All statuses", (s) => s.replace("_", " ").toLowerCase()).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button type="submit" className="adm-btn">Filter</button>
        {(q || status) && (
          <Link href="/admin/publications" className="adm-btn">Reset</Link>
        )}
      </form>

      {rows.length === 0 ? (
        <AdminEmpty>No publications.</AdminEmpty>
      ) : (
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Publication</th>
                <th>Owner</th>
                <th>Status</th>
                <th className="num">Escrow</th>
                <th className="num">MRR</th>
                <th className="num">Subs</th>
                <th className="num">Posts</th>
                <th className="num">Views 30d</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/p/${c.slug}`} className="adm-link flex items-center gap-1.5">
                      <span className="truncate max-w-[14rem]">{c.title}</span>
                      {c.featured && <span className="adm-warn text-[0.6rem]">★</span>}
                      {c.aiFlagged && <span className="adm-neg text-[0.6rem]"><Emoji e="🤖" label="AI" /> AI</span>}
                    </Link>
                    <span className="adm-faint text-[0.55rem]">{c.category}</span>
                  </td>
                  <td>
                    <span className="flex items-center gap-1.5">
                      <McHead uuid={c.ownerUuid} name={c.ownerName} size={16} />
                      <span className="truncate max-w-[8rem]">{c.ownerName}</span>
                    </span>
                  </td>
                  <td>
                    <Pill tone={statusTone(c.status)}>
                      {c.status.replace("_", " ").toLowerCase()}
                    </Pill>
                    {c.ownerModerated && <span className="adm-neg text-[0.55rem] block mt-0.5">owner hidden</span>}
                  </td>
                  <td className="num"><Money amount={c.escrow} /></td>
                  <td className="num"><Money amount={c.mrr} /></td>
                  <td className="num"><Num value={c.subscriberCount} /></td>
                  <td className="num"><Num value={c.postCount} /></td>
                  <td className="num"><Num value={views30d.get(c.id) ?? 0} /></td>
                  <td>
                    <div className="flex flex-wrap gap-1.5">
                      <Link href={`/admin/publications/${c.id}`} className="adm-btn">Record</Link>
                      {canWrite && (
                        <>
                          {c.status === "PENDING_REVIEW" && <PublicationActionForm publicationId={c.id} action="APPROVE" label="Approve" variant="primary" />}
                          {c.status === "SUSPENDED" ? (
                            <>
                              <PublicationActionForm publicationId={c.id} action="UNSUSPEND" label="Unsuspend" variant="primary" />
                              <PublicationActionForm publicationId={c.id} action="BAN" label="Ban" variant="danger" />
                            </>
                          ) : c.status === "BANNED" ? (
                            <PublicationActionForm publicationId={c.id} action="UNBAN" label="Unban" variant="primary" />
                          ) : c.status === "ARCHIVED" ? (
                            <PublicationActionForm publicationId={c.id} action="UNARCHIVE" label="Unarchive" variant="primary" />
                          ) : (
                            <>
                              <PublicationActionForm publicationId={c.id} action="SUSPEND" label="Suspend" variant="danger" />
                              <PublicationActionForm publicationId={c.id} action="BAN" label="Ban" variant="danger" />
                            </>
                          )}
                          {c.featured ? (
                            <PublicationActionForm publicationId={c.id} action="UNFEATURE" label="Unfeature" />
                          ) : (
                            <PublicationActionForm publicationId={c.id} action="FEATURE" label="Feature" />
                          )}
                          {c.aiFlagged ? (
                            <PublicationActionForm publicationId={c.id} action="AI_UNFLAG" label="Clear AI tag" />
                          ) : (
                            <PublicationActionForm publicationId={c.id} action="AI_FLAG" label="AI slop" variant="danger" />
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-3">
          <Pagination page={page} totalPages={totalPages} basePath="/admin/publications" sp={filterState(sp, ["q", "status"])} />
        </div>
      )}
    </Section>
  );
}
