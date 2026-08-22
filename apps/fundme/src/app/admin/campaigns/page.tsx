import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getCampaignAdminList, CAMPAIGN_STATUSES, type CampaignSort, type SortDir } from "@/lib/admin-analytics";
import { Section, Money, Num, Pill, Pagination, SortTh } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { CampaignActionForm, SeedGovReliefForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";

export default async function AdminCampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string; sort?: string; dir?: string }>;
}) {
  const me = await requireArea("campaigns");
  const canWrite = can(me.role, "campaigns", "write");
  const sp = await searchParams;
  const status = CAMPAIGN_STATUSES.includes(sp.status ?? "") ? sp.status : undefined;
  const q = sp.q?.trim() || undefined;
  const page = Number(sp.page ?? "1") || 1;
  const { rows, total, totalPages, sort, dir } = await getCampaignAdminList({
    status,
    q,
    page,
    sort: sp.sort as CampaignSort | undefined,
    dir: sp.dir as SortDir | undefined,
  });
  const sortSp = { q, status, sort, dir };

  return (
    <Section title="Campaigns" right={<span className="adm-faint text-xs">{total}</span>}>
      {canWrite && (
        <div className="adm-card mb-3 flex flex-wrap items-center justify-between gap-2 p-2">
          <span className="adm-faint text-xs">
            Government Relief drive: create the six department campaigns (active but unfeatured). Confirm a small donation
            forwards, then feature them to launch.
          </span>
          <SeedGovReliefForm />
        </div>
      )}
      <form method="get" className="flex flex-wrap gap-2 mb-3">
        <input name="q" defaultValue={q} placeholder="title or slug" className="adm-input flex-1 min-w-[12rem]" autoComplete="off" />
        <select name="status" defaultValue={status ?? ""} className="adm-select">
          <option value="">All statuses</option>
          {CAMPAIGN_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace("_", " ").toLowerCase()}
            </option>
          ))}
        </select>
        <input type="hidden" name="sort" value={sort} />
        <input type="hidden" name="dir" value={dir} />
        <button type="submit" className="adm-btn">Filter</button>
        {(q || status || sort !== "created" || dir !== "desc") && (
          <Link href="/admin/campaigns" className="adm-btn">Reset</Link>
        )}
      </form>

      {rows.length === 0 ? (
        <p className="text-xs adm-dim">No campaigns.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Campaign" col="title" sp={sortSp} basePath="/admin/campaigns" />
                <SortTh label="Owner" col="owner" sp={sortSp} basePath="/admin/campaigns" />
                <SortTh label="Status" col="status" sp={sortSp} basePath="/admin/campaigns" />
                <SortTh label="Raised" col="raised" sp={sortSp} basePath="/admin/campaigns" numeric />
                <SortTh label="Escrow" col="escrow" sp={sortSp} basePath="/admin/campaigns" numeric />
                <SortTh label="Backers" col="backers" sp={sortSp} basePath="/admin/campaigns" numeric />
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div className="flex items-center gap-1.5">
                      <Link href={`/admin/campaigns/${c.id}`} className="adm-link truncate max-w-[13rem]">
                        {c.title}
                      </Link>
                      {c.featured && <span className="adm-warn text-[0.6rem]">★</span>}
                      <Link href={`/c/${c.slug}`} className="adm-faint text-[0.7rem]" title="View on the player site">
                        ↗
                      </Link>
                    </div>
                    <span className="adm-faint text-[0.55rem]">{c.category}</span>
                  </td>
                  <td>
                    <span className="flex items-center gap-1.5">
                      <McHead uuid={c.ownerUuid} name={c.ownerName} size={16} />
                      <span className="truncate max-w-[8rem]">{c.ownerName}</span>
                    </span>
                  </td>
                  <td>
                    <Pill tone={c.status === "ACTIVE" ? "pos" : c.status === "SUSPENDED" ? "neg" : c.status === "PENDING_REVIEW" ? "warn" : "neutral"}>
                      {c.status.replace("_", " ").toLowerCase()}
                    </Pill>
                  </td>
                  <td className="num"><Money amount={c.raisedGross} /></td>
                  <td className="num"><Money amount={c.escrow} /></td>
                  <td className="num"><Num value={c.contributorCount} /></td>
                  <td>
                    {canWrite ? (
                      <div className="flex flex-wrap gap-1.5">
                        {c.status === "PENDING_REVIEW" && <CampaignActionForm campaignId={c.id} action="APPROVE" label="Approve" variant="primary" />}
                        {c.status === "SUSPENDED" ? (
                          <CampaignActionForm campaignId={c.id} action="UNSUSPEND" label="Unsuspend" />
                        ) : (
                          <CampaignActionForm campaignId={c.id} action="SUSPEND" label="Suspend" variant="danger" />
                        )}
                        {c.featured ? (
                          <CampaignActionForm campaignId={c.id} action="UNFEATURE" label="Unfeature" />
                        ) : (
                          <CampaignActionForm campaignId={c.id} action="FEATURE" label="Feature" />
                        )}
                      </div>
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
          <Pagination page={page} totalPages={totalPages} basePath="/admin/campaigns" sp={sortSp} />
        </div>
      )}
    </Section>
  );
}
