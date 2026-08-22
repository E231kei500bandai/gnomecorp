import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";

/**
 * Shown to signed-in users who haven't linked a Minecraft account yet, so the
 * next step (linking) is obvious on every page instead of buried in the nav.
 */
export async function LinkPromptBanner() {
  const user = await getCurrentUser();
  if (!user) return null;
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { status: true } });
  if (link?.status === "ACTIVE") return null;

  return (
    <div className="bg-[var(--gf-primary-soft)] border-b border-[var(--gf-border)]">
      <div className="max-w-6xl mx-auto px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-sm">
        <span className="text-[var(--gf-primary-dark)] font-medium">
          One more step to get started: link your Minecraft account so you can add funds, contribute, and run
          campaigns.
        </span>
        <Link href="/link" className="gf-btn gf-btn-primary text-sm px-3! py-1.5!">
          Link Minecraft
        </Link>
      </div>
    </div>
  );
}
