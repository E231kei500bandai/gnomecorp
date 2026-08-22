import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { can, canSeeAnyAdmin, type Area } from "@/lib/rbac";
import { env } from "@/lib/env";
import { getAdminStatus } from "@/lib/admin/status";
import { AdminSidebar, type AdminNavItem } from "@/components/admin/sidebar";
import { AdminStatusBar } from "@/components/admin/status-bar";

export const dynamic = "force-dynamic";

/**
 * The GnomeBeacon admin console shell: the shared .adm analyst theme with a left
 * sidebar (live actionable-count badges), a status bar (worker heartbeat, deploy
 * skew, money queues) and a mobile top strip. Nav is RBAC-filtered; pages enforce
 * the same with requireArea().
 */

// Each nav item carries the RBAC area it maps to. Badges are wired below from the
// single getAdminStatus() pass so the sidebar can never disagree with the status bar.
const NAV: (AdminNavItem & { area: Area })[] = [
  { href: "/admin", label: "Overview", area: "overview" },
  { href: "/admin/whisper", label: "Whisper", area: "whisper" },
  { href: "/admin/money", label: "Money", area: "money" },
  { href: "/admin/ads", label: "Ad review", area: "ads" },
  { href: "/admin/ads/campaigns", label: "Campaigns", area: "ads" },
  { href: "/admin/ads/accounts", label: "Accounts", area: "ads" },
  { href: "/admin/ads/publishers", label: "Publishers", area: "ads" },
  { href: "/admin/ads/payouts", label: "Payouts", area: "ads" },
  { href: "/admin/ads/deposits", label: "Deposits", area: "ads" },
  { href: "/admin/serving", label: "Serving", area: "ads" },
  { href: "/admin/identities", label: "Identities", area: "identity" },
  { href: "/admin/conflicts", label: "Conflicts", area: "identity" },
  { href: "/admin/audit", label: "Audit", area: "audit" },
  { href: "/admin/ops", label: "Ops", area: "ops" },
  { href: "/admin/access", label: "Access", area: "access" },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  if (!canSeeAnyAdmin(user.role)) redirect("/");
  const s = await getAdminStatus();

  const badges: Record<string, number> = {
    "/admin/money": s.moneyOpsToAction,
    "/admin/ads": s.pendingCampaigns,
    "/admin/ads/campaigns": s.pendingCampaigns,
    "/admin/ads/publishers": s.pendingPublishers,
    "/admin/ads/payouts": s.payoutsToAction + s.adWithdrawalsToAction,
    "/admin/ads/deposits": s.openDeposits,
    "/admin/conflicts": s.openConflicts,
    "/admin/ops": s.openQuarantine,
  };
  const items: AdminNavItem[] = NAV.filter((n) => can(user.role, n.area, "read")).map(({ href, label }) => ({
    href,
    label,
    badge: badges[href] || undefined,
  }));

  return (
    <div className="adm flex min-h-screen flex-col sm:h-screen sm:flex-row sm:overflow-hidden">
      <aside className="adm-side hidden w-52 shrink-0 flex-col sm:flex sm:h-screen">
        <div className="px-4 py-3 text-sm font-semibold text-white">GnomeBeacon admin</div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <AdminSidebar items={items} />
        </div>
        <div className="border-t border-[color:var(--adm-border)] px-4 py-3">
          <Link href="/" className="adm-link text-xs">
            ← Back to GnomePay
          </Link>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col sm:h-screen sm:min-h-0">
        <AdminStatusBar
          status={{
            firmName: env.adsDepositAccountName(),
            firmId: 3605, // GnomeBeacon firm; ad money custody is isolated from the main account
            acctId: env.adsDepositAccountId(),
            build: s.buildId,
            workerStale: s.workerStale,
            lastPollAt: s.lastPollAt,
            outflowsToAction: s.payoutsToAction + s.adWithdrawalsToAction,
            moneyOpsToAction: s.moneyOpsToAction,
            openDeposits: s.openDeposits,
            openQuarantine: s.openQuarantine,
          }}
        />
        <div className="adm-topbar flex items-center gap-3 px-3 py-2 sm:hidden">
          <span className="shrink-0 text-xs font-semibold">Admin</span>
          <AdminSidebar items={items} horizontal />
        </div>
        <main id="main" className="min-w-0 flex-1 p-4 sm:p-6 sm:min-h-0 sm:overflow-y-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
