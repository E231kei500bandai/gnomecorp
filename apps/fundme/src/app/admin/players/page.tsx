import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import {
  getPlayerReport,
  queryPlayerRoster,
  PLAYER_FILTERS,
  type PlayerSort,
  type PlayerFilter,
  type SortDir,
} from "@/lib/reports";
import { Kpi, KpiGrid, Section, Money, Num, Pill, Pagination, SortTh } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { RefundContributionForm, SuspendUserForm, ReturnWalletForm, ReturnEscrowButtons, EscheatWalletForm } from "@/components/admin/forms";

const FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "linked", label: "Linked" },
  { value: "unlinked", label: "Unlinked" },
  { value: "creators", label: "Creators" },
  { value: "admin", label: "Admins" },
];

export const dynamic = "force-dynamic";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string; sort?: string; filter?: string; dir?: string; page?: string }>;
}) {
  const me = await requireArea("players");
  const canWrite = can(me.role, "players", "write");
  const isOwner = me.role === "SUPER_ADMIN";
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const filter: PlayerFilter = (PLAYER_FILTERS as readonly string[]).includes(sp.filter ?? "") ? (sp.filter as PlayerFilter) : "all";
  const page = Number(sp.page ?? "1") || 1;

  const { rows, total, totalPages, sort, dir } = await queryPlayerRoster({
    query: q,
    sort: sp.sort as PlayerSort | undefined,
    dir: sp.dir as SortDir | undefined,
    filter,
    page,
  });

  const viewId = sp.view?.trim() || (q && rows.length === 1 ? rows[0].id : "");
  const report = viewId ? await getPlayerReport(viewId) : null;

  // Roster state preserved when opening a user (so "← roster" returns here).
  const state = new URLSearchParams();
  if (q) state.set("q", q);
  if (sort !== "recent") state.set("sort", sort);
  if (dir !== "desc") state.set("dir", dir);
  if (filter !== "all") state.set("filter", filter);
  if (page > 1) state.set("page", String(page));
  const stateQs = state.toString();
  const rosterHref = `/admin/players${stateQs ? `?${stateQs}` : ""}`;

  // Carried across sort-header clicks and pagination (sort/dir drive the arrows).
  const sortSp = { q: q || undefined, filter: filter !== "all" ? filter : undefined, sort, dir };

  return (
    <>
      {report && (
        <Section
          title="User"
          right={
            <span className="flex items-center gap-3 text-xs">
              <a href={`/admin/players/${report.user.id}/dossier`} className="adm-link">
                Download dossier (JSON)
              </a>
              <Link href={rosterHref} className="adm-link">
                ← roster
              </Link>
            </span>
          }
        >
          <div className="flex items-center gap-3 mb-3">
            <McHead uuid={report.link?.uuid} name={report.link?.playerName} size={40} />
            <div className="min-w-0">
              <div className="font-semibold truncate">{report.link?.playerName ?? report.user.name ?? "Unknown"}</div>
              <div className="adm-faint text-[0.62rem] adm-num break-all">{report.link?.uuid ?? "not linked"}</div>
              <div className="adm-faint text-[0.62rem] break-all">
                discord {report.user.discordId ? <span className="adm-num">{report.user.discordId}</span> : <span className="italic">none</span>}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {report.user.role === "ADMIN" && <Pill tone="warn">admin</Pill>}
              {report.user.suspendedAt && <Pill tone="neg">suspended</Pill>}
              <Pill tone={report.link ? "pos" : "neutral"}>{report.link ? "linked" : "unlinked"}</Pill>
            </div>
          </div>

          {canWrite && report.user.role !== "ADMIN" && report.user.role !== "SUPER_ADMIN" && (
            <div className="mb-3 rounded-md border border-[var(--gf-border)] p-3">
              <div className="adm-section-title mb-1.5">Moderation</div>
              <SuspendUserForm
                userId={report.user.id}
                suspended={!!report.user.suspendedAt}
                suspendedReason={report.user.suspendedReason}
              />
              {!report.user.suspendedAt && (
                <p className="adm-faint text-[0.7rem] mt-1.5">
                  Locks them out of the whole site, drops them from the leaderboard, and takes down their live campaigns.
                </p>
              )}
            </div>
          )}

          {canWrite && report.user.suspendedAt && (
            <div className="mb-3 rounded-md border border-[var(--gf-border)] p-3">
              <div className="adm-section-title mb-1.5">Return custodied funds</div>
              <p className="adm-faint text-[0.7rem] mb-2">
                Send this suspended user&apos;s held funds back out through the Treasury. Wallet balance goes to their linked
                Minecraft account; for each campaign below, pay the escrow to the owner or refund the donors.
              </p>
              <ReturnWalletForm userId={report.user.id} balance={report.balance} linked={!!report.link} />
            </div>
          )}

          {isOwner && report.user.id !== me.id && (
            <div className="mb-3 rounded-md border border-[var(--gf-border)] p-3">
              <div className="adm-section-title mb-1.5">Escheat wallet to owner wallet</div>
              <EscheatWalletForm userId={report.user.id} balance={report.balance} />
            </div>
          )}

          <KpiGrid cols={4}>
            <Kpi label="Balance" value={<Money amount={report.balance} />} />
            <Kpi label="Deposited" value={<Money amount={report.totalDeposited} />} />
            <Kpi label="Withdrawn" value={<Money amount={report.totalWithdrawn} />} />
            <Kpi label="Contributed" value={<Money amount={report.totalContributed} />} sub={`${report.contributionCount} gifts`} />
          </KpiGrid>

          <div className="grid gap-4 lg:grid-cols-2 mt-4">
            {report.campaigns.length > 0 && (
              <div>
                <div className="adm-section-title mb-1.5">Campaigns</div>
                <table className="adm-table">
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Status</th>
                      <th className="num">Raised</th>
                      <th className="num">Escrow</th>
                      {canWrite && report.user.suspendedAt && <th>Return escrow</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {report.campaigns.map((c) => (
                      <tr key={c.id}>
                        <td className="truncate max-w-[12rem]">
                          <Link href={`/c/${c.slug}`} className="adm-link">
                            {c.title}
                          </Link>
                        </td>
                        <td>
                          <Pill tone={c.status === "ACTIVE" ? "pos" : c.status === "SUSPENDED" ? "neg" : "neutral"}>{c.status.toLowerCase()}</Pill>
                        </td>
                        <td className="num">
                          <Money amount={c.raisedNet} />
                        </td>
                        <td className="num">
                          <Money amount={c.escrow} />
                        </td>
                        {canWrite && report.user.suspendedAt && (
                          <td>
                            {Number(c.escrow) > 0 ? (
                              <ReturnEscrowButtons campaignId={c.id} escrow={c.escrow} />
                            ) : (
                              <span className="adm-faint text-xs">-</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {report.recentContributions.length > 0 && (
              <div>
                <div className="adm-section-title mb-1.5">Recent contributions</div>
                <table className="adm-table">
                  <tbody>
                    {report.recentContributions.slice(0, 10).map((c) => (
                      <tr key={c.id}>
                        <td className="truncate max-w-[12rem]">{c.campaign}</td>
                        <td className="num">
                          <Money amount={c.gross} />
                        </td>
                        <td className="adm-faint adm-num text-[0.6rem]">{c.id.slice(0, 8)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Section>
      )}

      <Section title="Users" right={<span className="adm-faint text-xs">{total}</span>}>
        <form method="get" className="flex flex-wrap gap-2 mb-3">
          <input name="q" defaultValue={q} placeholder="name, uuid, or discord id" className="adm-input flex-1 min-w-[14rem]" autoComplete="off" />
          <AutoSubmitSelect name="filter" defaultValue={filter} aria-label="Filter" options={FILTER_OPTIONS} className="adm-select" />
          <input type="hidden" name="sort" value={sort} />
          <input type="hidden" name="dir" value={dir} />
          <button type="submit" className="adm-btn">Search</button>
          {(q || sort !== "recent" || dir !== "desc" || filter !== "all") && (
            <Link href="/admin/players" className="adm-btn">Reset</Link>
          )}
        </form>

        {rows.length === 0 ? (
          <p className="text-xs adm-dim">No users{q ? ` matching "${q}"` : ""}.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <SortTh label="User" col="name" sp={sortSp} basePath="/admin/players" />
                  <SortTh label="Balance" col="balance" sp={sortSp} basePath="/admin/players" numeric />
                  <SortTh label="Deposited" col="deposited" sp={sortSp} basePath="/admin/players" numeric />
                  <SortTh label="Contributed" col="contributed" sp={sortSp} basePath="/admin/players" numeric />
                  <SortTh label="Campaigns" col="campaigns" sp={sortSp} basePath="/admin/players" numeric />
                  <SortTh label="Raised" col="raised" sp={sortSp} basePath="/admin/players" numeric />
                  <SortTh label="Escrow" col="escrow" sp={sortSp} basePath="/admin/players" numeric />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link href={`/admin/players?view=${p.id}${stateQs ? `&${stateQs}` : ""}`} className="flex items-center gap-2 adm-rowlink">
                        <McHead uuid={p.uuid} name={p.name} size={18} />
                        <span className="flex flex-col min-w-0">
                          <span className="flex items-center gap-2">
                            <span className="truncate max-w-[12rem]">{p.name}</span>
                            {p.role === "ADMIN" && <Pill tone="warn">admin</Pill>}
                            {!p.linked && <span className="adm-faint text-[0.55rem] uppercase">unlinked</span>}
                          </span>
                          {p.discordId && <span className="adm-faint adm-num text-[0.55rem] leading-tight truncate">discord {p.discordId}</span>}
                        </span>
                      </Link>
                    </td>
                    <td className="num"><Money amount={p.balance} /></td>
                    <td className="num"><Money amount={p.deposited} /></td>
                    <td className="num"><Money amount={p.contributed} /></td>
                    <td className="num"><Num value={p.campaigns} /></td>
                    <td className="num"><Money amount={p.raised} /></td>
                    <td className="num"><Money amount={p.escrow} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="mt-3">
            <Pagination page={page} totalPages={totalPages} basePath="/admin/players" sp={sortSp} />
          </div>
        )}
      </Section>

      {canWrite && (
        <Section title="Refunds">
          <RefundContributionForm />
        </Section>
      )}
    </>
  );
}
