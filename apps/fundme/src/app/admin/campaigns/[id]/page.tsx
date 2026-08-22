import Link from "next/link";
import { notFound } from "next/navigation";
import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { getAdminCampaignDetail } from "@/lib/admin-analytics";
import { formatMoney } from "@/lib/money";
import { Kpi, KpiGrid, Section, Money, Num, Pill } from "@/components/admin/ui";
import { McHead } from "@/components/mc-head";
import { CampaignActionForm, RefundContributionButton, EscheatEscrowForm } from "@/components/admin/forms";

export const dynamic = "force-dynamic";

function statusTone(s: string) {
  if (s === "ACTIVE") return "pos" as const;
  if (s === "SUSPENDED") return "neg" as const;
  if (s === "PENDING_REVIEW") return "warn" as const;
  return "neutral" as const;
}

export default async function AdminCampaignDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireArea("campaigns");
  const canWrite = can(me.role, "campaigns", "write");
  const canRefund = can(me.role, "players", "write");
  const isOwner = me.role === "SUPER_ADMIN";
  const { id } = await params;
  const c = await getAdminCampaignDetail(id);
  if (!c) notFound();

  return (
    <>
      <Section
        title="Campaign"
        right={
          <Link href="/admin/campaigns" className="adm-link text-xs">
            back to list
          </Link>
        }
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-base font-semibold">{c.title}</span>
              {c.featured && <span className="adm-warn text-xs">featured</span>}
              <Pill tone={statusTone(c.status)}>{c.status.replace("_", " ").toLowerCase()}</Pill>
              <span className="adm-faint text-[0.6rem]">{c.category}</span>
            </div>
            <p className="adm-faint text-xs mt-1 max-w-[40rem]">{c.summary}</p>
            {c.status === "SUSPENDED" && c.suspendedReason?.trim() && (
              <p className="adm-neg text-xs mt-1 max-w-[40rem]">
                <span className="uppercase tracking-wide text-[0.6rem] mr-1">reason</span>
                {c.suspendedReason.trim()}
              </p>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs">
              <Link href={`/c/${c.slug}`} className="adm-link">
                View on the player site
              </Link>
              <a href={`/admin/campaigns/${c.id}/dossier`} className="adm-link">
                Download dossier (JSON)
              </a>
              <span className="adm-dim">
                created {c.createdAt.slice(0, 10)}
                {c.deadline ? `, ends ${c.deadline.slice(0, 10)}` : ""}
              </span>
              <span className="adm-dim">{c.updateCount} update(s)</span>
            </div>
          </div>
          {canWrite && (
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
          )}
        </div>
      </Section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Section title="Creator">
          <div className="flex items-center gap-2.5">
            <McHead uuid={c.owner.uuid} name={c.owner.name} size={36} />
            <div className="min-w-0">
              <div className="font-semibold truncate">{c.owner.name}</div>
              <div className="adm-faint text-[0.6rem] adm-num break-all">{c.owner.uuid ?? "not linked"}</div>
              <div className="adm-faint text-[0.6rem]">
                {c.beneficiaryType === "OTHER" ? `pays out to ${c.payoutName ?? "another player"}` : "pays out to creator"}
              </div>
            </div>
          </div>
        </Section>
        <div className="lg:col-span-2">
          <KpiGrid cols={4}>
            <Kpi label="Raised (gross)" value={<Money amount={c.raisedGross} />} sub={c.goalAmount ? `of $${formatMoney(c.goalAmount)}` : "open-ended"} />
            <Kpi label="Raised (net)" value={<Money amount={c.raisedNet} />} />
            <Kpi label="Escrow (available)" value={<Money amount={c.escrow} />} />
            <Kpi label="Backers" value={<Num value={c.backerCount} />} sub={`${c.contributionCount} gifts`} />
          </KpiGrid>
        </div>
      </div>

      {isOwner && (
        <Section title="Escheat escrow to owner wallet">
          <EscheatEscrowForm campaignId={c.id} escrow={c.escrow} />
        </Section>
      )}

      {c.rewardTiers.length > 0 && (
        <Section title="Reward tiers">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Tier</th>
                <th className="num">Min</th>
                <th className="num">Claimed</th>
              </tr>
            </thead>
            <tbody>
              {c.rewardTiers.map((t) => (
                <tr key={t.id}>
                  <td className="truncate max-w-[20rem]">{t.title}</td>
                  <td className="num">
                    <Money amount={t.minAmount} />
                  </td>
                  <td className="num">
                    {t.claimed}
                    {t.limit != null ? ` / ${t.limit}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <Section title="Contributors" right={<span className="adm-faint text-xs">{c.contributions.length}</span>}>
        {c.contributions.length === 0 ? (
          <p className="text-xs adm-dim">No contributions yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Contributor</th>
                  <th className="num">Gross</th>
                  <th className="num">Net</th>
                  <th>Reward</th>
                  <th>Message</th>
                  <th>When</th>
                  {canRefund && <th>Action</th>}
                </tr>
              </thead>
              <tbody>
                {c.contributions.map((ct) => (
                  <tr key={ct.id} className={ct.refunded ? "opacity-60" : ""}>
                    <td>
                      <span className="flex items-center gap-1.5">
                        <McHead uuid={ct.uuid} name={ct.name} size={16} />
                        <span className="truncate max-w-[10rem]">{ct.name}</span>
                        {ct.anonymous && <span className="adm-faint text-[0.55rem] uppercase">anon</span>}
                      </span>
                    </td>
                    <td className="num">
                      <Money amount={ct.gross} />
                    </td>
                    <td className="num">
                      <Money amount={ct.net} />
                    </td>
                    <td className="adm-faint text-[0.7rem] truncate max-w-[8rem]">{ct.rewardTitle ?? ""}</td>
                    <td className="adm-faint text-[0.7rem] truncate max-w-[12rem]" title={ct.message ?? ""}>{ct.message ?? ""}</td>
                    <td className="adm-num adm-dim whitespace-nowrap">{ct.createdAt.replace("T", " ").slice(0, 16)}</td>
                    {canRefund && (
                      <td>
                        {ct.refunded ? (
                          <span className="adm-faint text-xs">refunded</span>
                        ) : (
                          <RefundContributionButton contributionId={ct.id} />
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {c.payouts.length > 0 && (
        <Section title="Payouts">
          <table className="adm-table">
            <thead>
              <tr>
                <th>When</th>
                <th>To</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {c.payouts.map((p) => (
                <tr key={p.id}>
                  <td className="adm-num adm-dim whitespace-nowrap">{p.createdAt.replace("T", " ").slice(0, 16)}</td>
                  <td className="truncate max-w-[12rem]">{p.toName ?? ""}</td>
                  <td className="num">
                    <Money amount={p.amount} />
                  </td>
                  <td>
                    <Pill tone={p.status === "SENT" ? "pos" : p.status === "FAILED" ? "neg" : "warn"}>{p.status}</Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}
