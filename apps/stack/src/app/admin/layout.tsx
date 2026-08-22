import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { can, canSeeAnyAdmin, type Area } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { getAdminStatus } from "@/lib/admin/status";
import { AdminSidebar, type NavItem } from "@/components/admin/sidebar";
import { AdminStatusBar } from "@/components/admin/status-bar";

export const dynamic = "force-dynamic";

// Each nav item carries the RBAC area it maps to, so the sidebar can be filtered
// to exactly what a role may read. Pages enforce the same with requireArea().
const NAV: (NavItem & { area: Area })[] = [
  { href: "/admin", label: "Overview", area: "overview" },
  { href: "/admin/publications", label: "Publications", area: "publications" },
  { href: "/admin/posts", label: "Posts", area: "posts" },
  { href: "/admin/comment-media", label: "Comment media", area: "media" },
  { href: "/admin/post-media", label: "Post media", area: "media" },
  { href: "/admin/awards", label: "Awards", area: "media" },
  { href: "/admin/treasury", label: "Treasury", area: "treasury" },
  { href: "/admin/deposits", label: "Deposits", area: "deposits" },
  { href: "/admin/withdrawals", label: "Payouts", area: "withdrawals" },
  { href: "/admin/refunds", label: "Refunds", area: "refunds" },
  { href: "/admin/reports", label: "Reports", area: "reports" },
  { href: "/admin/ledger", label: "Ledger", area: "ledger" },
  { href: "/admin/players", label: "Users", area: "players" },
  { href: "/admin/audit", label: "Audit", area: "audit" },
  { href: "/admin/settings", label: "Site control", area: "settings" },
  { href: "/admin/access", label: "Admin access", area: "adminMgmt" },
];

export default async function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await requireUser();
  if (!canSeeAnyAdmin(user.role)) redirect("/");
  const [s, openReports] = await Promise.all([getAdminStatus(), prisma.report.count({ where: { status: "OPEN" } })]);
  const nav = NAV.filter((n) => can(user.role, n.area, "read")).map((n) => {
    if (n.href === "/admin/withdrawals" && s.withdrawalsToAction > 0) return { ...n, badge: s.withdrawalsToAction };
    if (n.href === "/admin/reports" && openReports > 0) return { ...n, badge: openReports };
    return n;
  });

  return (
    <div className="adm flex flex-col md:flex-row min-h-screen md:h-screen md:overflow-hidden w-full">
      <AdminSidebar items={nav} />
      <div className="flex-1 min-w-0 flex flex-col md:h-screen md:min-h-0">
        <AdminStatusBar
          status={{
            firmName: env.firmName(),
            firmId: env.firmAccountId(),
            build: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev",
            workerStale: s.workerStale,
            lastPolledAt: s.lastPolledAt,
            withdrawalsToAction: s.withdrawalsToAction,
            pendingVerifs: s.pendingVerifs,
            unattributed: s.unattributed,
          }}
        />
        {/* Only the content panel scrolls on desktop; the sidebar and top bar
            stay fixed as part of the viewport-height shell. */}
        <main className="flex-1 p-4 md:p-6 space-y-5 md:min-h-0 md:overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
