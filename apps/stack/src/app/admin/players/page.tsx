import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import {
  getPlayerReport,
  getPlayerDirectory,
  PLAYER_SORTS,
  PLAYER_FILTERS,
  type PlayerSort,
  type PlayerFilter,
} from "@/lib/reports";
import { Kpi, KpiGrid, Section, Money, Num, Pill, statusTone, AdminEmpty } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { UserModerationForm } from "@/components/admin/moderation-forms";

const SORT_OPTIONS = [
  { value: "recent", label: "Newest" },
  { value: "name", label: "Name A-Z" },
  { value: "balance", label: "Balance" },
  { value: "supported", label: "Supported" },
  { value: "raised", label: "Raised" },
];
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
  searchParams: Promise<{ q?: string; view?: string; sort?: string; filter?: string }>;
}) {
  const me = await requireArea("players");
  const canWrite = can(me.role, "players", "write");
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const sort: PlayerSort = (PLAYER_SORTS as readonly string[]).includes(sp.sort ?? "") ? (sp.sort as PlayerSort) : "recent";
  const filter: PlayerFilter = (PLAYER_FILTERS as readonly string[]).includes(sp.filter ?? "") ? (sp.filter as PlayerFilter) : "all";

  const directory = await getPlayerDirectory({ query: q, sort, filter });
  const viewId = sp.view?.trim() || (q && directory.length === 1 ? directory[0].id : "");
  const report = viewId ? await getPlayerReport(viewId) : null;

  const state = new URLSearchParams();
  if (q) state.set("q", q);
  if (sort !== "recent") state.set("sort", sort);
  if (filter !== "all") state.set("filter", filter);
  const stateQs = state.toString();
  const rosterHref = `/admin/players${stateQs ? `?${stateQs}` : ""}`;

  return (
    <>
      {report && (
        <Section
          title="User"
          right={
            <Link href={rosterHref} className="adm-link text-xs">
              ← roster
            </Link>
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
              {report.user.moderation !== "NONE" && <Pill tone="neg">{report.user.moderation.toLowerCase()}</Pill>}
              <Pill tone={report.link ? "pos" : "neutral"}>{report.link ? "linked" : "unlinked"}</Pill>
            </div>
          </div>

          <KpiGrid cols={4}>
            <Kpi label="Balance" value={<Money amount={report.balance} />} />
            <Kpi label="Deposited" value={<Money amount={report.totalDeposited} />} />
            <Kpi label="Withdrawn" value={<Money amount={report.totalWithdrawn} />} />
            <Kpi label="Supported" value={<Money amount={report.totalSupported} />} sub={`${report.purchaseCount} purchases`} />
          </KpiGrid>

          {(canWrite || report.user.moderation !== "NONE") && (
            <div className="adm-card p-3 mt-4">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="adm-section-title">Account moderation</span>
                <Pill tone={report.user.moderation !== "NONE" ? "neg" : "pos"}>
                  {report.user.moderation !== "NONE" ? report.user.moderation.toLowerCase() : "active"}
                </Pill>
              </div>
              {report.user.moderationReason && (
                <p className="adm-faint text-xs mb-2 whitespace-pre-wrap">Reason: {report.user.moderationReason}</p>
              )}
              {!canWrite ? (
                <p className="adm-faint text-xs">view only</p>
              ) : report.user.role === "ADMIN" || report.user.role === "SUPER_ADMIN" ? (
                <p className="adm-faint text-xs">Staff accounts can&apos;t be suspended here.</p>
              ) : (
                <UserModerationForm userId={report.user.id} moderation={report.user.moderation} />
              )}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2 mt-4">
            {report.publications.length > 0 && (
              <div>
                <div className="adm-section-title mb-1.5">Publications</div>
                <table className="adm-table">
                  <tbody>
                    {report.publications.map((c) => (
                      <tr key={c.id}>
                        <td className="truncate max-w-[12rem]">
                          <Link href={`/p/${c.slug}`} className="adm-link">
                            {c.title}
                          </Link>
                          <span className="adm-faint text-[0.55rem] ml-1">{c.subscriberCount} subs · {c.postCount} posts</span>
                        </td>
                        <td>
                          <Pill tone={statusTone(c.status)}>{c.status.toLowerCase()}</Pill>
                        </td>
                        <td className="num">
                          <Money amount={c.raisedNet} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {report.recentPurchases.length > 0 && (
              <div>
                <div className="adm-section-title mb-1.5">Recent purchases</div>
                <table className="adm-table">
                  <tbody>
                    {report.recentPurchases.slice(0, 10).map((c) => (
                      <tr key={`${c.kind}-${c.id}`}>
                        <td className="truncate max-w-[12rem]">
                          {c.publication}
                          <span className="adm-faint text-[0.55rem] ml-1 uppercase">{c.kind}</span>
                        </td>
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

      <Section title="Users" right={<span className="adm-faint text-xs">{directory.length}{directory.length === 100 ? "+" : ""}</span>}>
        <form method="get" className="flex flex-wrap gap-2 mb-3">
          <input name="q" defaultValue={q} placeholder="name, uuid, or discord id" className="adm-input flex-1 min-w-[14rem]" autoComplete="off" />
          <AutoSubmitSelect name="sort" defaultValue={sort} aria-label="Sort" options={SORT_OPTIONS} className="adm-select" />
          <AutoSubmitSelect name="filter" defaultValue={filter} aria-label="Filter" options={FILTER_OPTIONS} className="adm-select" />
          <button type="submit" className="adm-btn">Search</button>
          {(q || sort !== "recent" || filter !== "all") && (
            <Link href="/admin/players" className="adm-btn">Reset</Link>
          )}
        </form>

        {directory.length === 0 ? (
          <AdminEmpty>No users{q ? ` matching "${q}"` : ""}.</AdminEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th className="num">Balance</th>
                  <th className="num">Deposited</th>
                  <th className="num">Supported</th>
                  <th className="num">Pubs</th>
                  <th className="num">Raised</th>
                </tr>
              </thead>
              <tbody>
                {directory.map((p) => (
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
                    <td className="num"><Money amount={p.supported} /></td>
                    <td className="num"><Num value={p.publications} /></td>
                    <td className="num"><Money amount={p.raised} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
