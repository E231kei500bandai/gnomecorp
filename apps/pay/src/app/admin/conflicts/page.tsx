import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { listConflictsPage, type ConflictRow } from "@/lib/conflicts";
import { SITE_LABEL } from "@/lib/sites/labels";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, StatusPill, AdminEmpty, Pagination, TableWrap } from "@/components/admin/ui";
import { ConflictReviewForm } from "./review-form";

export const metadata = { title: "Identity conflicts · GnomeBeacon" };
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  DISCORD_MULTIPLE_MC: "One Discord → different Minecraft accounts",
  MC_MULTIPLE_DISCORD: "One Minecraft account → different Discords",
};

function short(u: string | null): string {
  return u ? u.slice(0, 8) : "-";
}

export default async function ConflictsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  await requireArea("identity");
  const sp = await searchParams;
  const { rows, total, openCount, totalPages, page } = await listConflictsPage(Number(sp.page ?? "1") || 1);

  return (
    <div className="flex flex-col gap-5">
      <Section
        title="Identity conflicts"
        right={
          <span className="adm-faint text-xs">
            {openCount} open · {total} total
          </span>
        }
        bare
      >
        {rows.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>No conflicts.</AdminEmpty>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {rows.map((c) => (
              <ConflictCard key={c.id} c={c} />
            ))}
          </div>
        )}
      </Section>

      {totalPages > 1 && <Pagination page={page} totalPages={totalPages} basePath="/admin/conflicts" />}
    </div>
  );
}

function ConflictCard({ c }: { c: ConflictRow }) {
  return (
    <div className="adm-card flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-[color:var(--adm-text)]">{KIND_LABEL[c.kind] ?? c.kind}</span>
        <StatusPill status={c.status} />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {c.identityId && (
          <Link href={`/admin/identities/${c.identityId}`} className="adm-link">
            {c.canonical?.mcName ?? "identity"}
          </Link>
        )}
        {c.discordId && <span className="font-mono adm-dim">Discord {c.discordId}</span>}
        {c.mcUuid && <span className="font-mono adm-dim">MC {c.mcUuid}</span>}
      </div>

      <TableWrap>
        <table className="adm-table">
          <thead>
            <tr>
              <th>Site</th>
              <th>Minecraft</th>
              <th>UUID</th>
              <th>Linked</th>
            </tr>
          </thead>
          <tbody>
            {c.accounts.length === 0 ? (
              <tr>
                <td colSpan={4} className="text-xs adm-dim">
                  {JSON.stringify(c.detail)}
                </td>
              </tr>
            ) : (
              c.accounts.map((a) => {
                const isCanonical = !!(c.canonical && a.mcUuid && a.mcUuid === c.canonical.mcUuid);
                return (
                  <tr key={`${a.site}:${a.siteUserId}`}>
                    <td>{SITE_LABEL[a.site] ?? a.site}</td>
                    <td>
                      {a.mcName ?? "-"}
                      {isCanonical && <span className="ml-1.5 text-xs adm-link">canonical</span>}
                    </td>
                    <td className="font-mono text-xs">{short(a.mcUuid)}</td>
                    <td>{a.linkedOnSite ? "yes" : "no"}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </TableWrap>

      {c.reviewedAt && (
        <p className="text-xs adm-dim">
          Last actioned {formatAdminDate(c.reviewedAt)}
          {c.reviewedByLabel ? ` by ${c.reviewedByLabel}` : ""}
        </p>
      )}

      <ConflictReviewForm conflictId={c.id} note={c.note} />

      <div className="text-[10px] adm-faint">Created {formatAdminDate(c.createdAt)}</div>
    </div>
  );
}
