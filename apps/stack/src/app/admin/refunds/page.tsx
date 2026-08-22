import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { resolveUserId } from "@/lib/user-search";
import { listUserPurchases } from "@/lib/refunds";
import { Section, Money, AdminEmpty } from "@/components/admin/ui";
import { formatAdminDate } from "@/lib/admin-format";
import { PlayerNameInput } from "@/components/forms/player-name-input";
import { RefundPurchaseForm, CompUnlockForm } from "@/components/admin/refund-forms";

export const dynamic = "force-dynamic";

/**
 * Discretionary refunds + comps (the Terms promise them; this is the mechanism).
 * Look a user up, see everything they've paid for, refund a purchase (optionally
 * revoking the access it bought), or comp them a free unlock.
 */
export default async function RefundsPage({ searchParams }: { searchParams: Promise<{ u?: string }> }) {
  const me = await requireArea("refunds");
  const canWrite = can(me.role, "refunds", "write");
  const { u } = await searchParams;
  const userId = u ? await resolveUserId(u.trim()) : null;
  const user = userId
    ? await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, displayName: true, minecraftLink: { select: { playerName: true } } },
      })
    : null;
  const purchases = user ? await listUserPurchases(user.id) : [];
  const shownName = user ? (user.minecraftLink?.playerName ?? user.displayName ?? user.name ?? user.id) : null;

  return (
    <>
      <Section title="Refunds">
        <p className="adm-faint text-xs mb-3">
          A refund credits the buyer&apos;s wallet back in full and reverses the original split: each recipient
          (creator escrow, member shares) is debited up to its current balance, and OPERATING absorbs anything
          already paid out. Refunding never deletes history; revoking is a separate checkbox.
        </p>
        <form method="get" className="flex items-end gap-2">
          <label className="text-xs">
            <span className="adm-faint block mb-1">Find a user</span>
            <PlayerNameInput name="u" variant="adm" search="users" defaultValue={u ?? ""} placeholder="Name, id, or UUID" />
          </label>
          <button type="submit" className="adm-btn">
            Look up
          </button>
        </form>
        {u && !user && <p className="adm-neg text-xs mt-2">No user matches &quot;{u}&quot;.</p>}
      </Section>

      {user && (
        <Section title={`Purchases · ${shownName}`} right={<span className="adm-faint text-xs adm-num">{purchases.length}</span>}>
          {purchases.length === 0 ? (
            <AdminEmpty>No purchases.</AdminEmpty>
          ) : (
            <div className="overflow-x-auto">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Purchase</th>
                    <th>Detail</th>
                    <th className="num">Amount</th>
                    <th>When</th>
                    <th>Status</th>
                    <th>Refund</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((p) => (
                    <tr key={`${p.kind}:${p.id}`}>
                      <td>{p.label}</td>
                      <td className="adm-faint">{p.detail}</td>
                      <td className="num">
                        <Money amount={p.amount} />
                      </td>
                      <td className="adm-num adm-dim">{formatAdminDate(p.createdAt, "date")}</td>
                      <td>
                        {p.refundedAt ? (
                          <span className="adm-warn text-xs">refunded {formatAdminDate(p.refundedAt, "date")}</span>
                        ) : p.refundable ? (
                          <span className="adm-faint text-xs">paid</span>
                        ) : (
                          <span className="adm-faint text-xs">comped</span>
                        )}
                      </td>
                      <td>
                        {canWrite && p.refundable ? (
                          <RefundPurchaseForm kind={p.kind} id={p.id} amount={p.amount} canRevoke={p.canRevoke} />
                        ) : (
                          <span className="adm-faint text-xs">-</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}

      {canWrite && (
        <Section title="Comp access">
          <p className="adm-faint text-xs mb-3">Grant a free unlock of one post. No money moves; shows as comped above.</p>
          <CompUnlockForm />
        </Section>
      )}
    </>
  );
}
