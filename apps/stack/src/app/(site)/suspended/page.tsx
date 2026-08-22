import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { getCurrentUser } from "@/lib/auth";
import { isLockedOut, isBanned } from "@/lib/moderation";
import { prisma } from "@/lib/db";
import { AccountLockoutScreen } from "@/components/account-lockout-screen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Account suspended", robots: { index: false } };

// The canonical destination for a locked-out account (requireActiveUser redirects
// here). The (site) layout already swaps in the lockout for moderated users, so this
// only renders for the rare direct hit; a normal account is bounced home.
export default async function SuspendedPage() {
  const user = await getCurrentUser();
  if (!user || !isLockedOut(user.moderation)) redirect("/");
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { moderationReason: true } });
  return <AccountLockoutScreen banned={isBanned(user.moderation)} reason={row?.moderationReason ?? null} />;
}
