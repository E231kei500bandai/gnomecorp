import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { DismissibleBanner } from "@/components/dismissible-banner";

/**
 * Shown to signed-in users who haven't linked a Minecraft account yet, so the
 * next step (linking) is obvious on every page instead of buried in the nav.
 * Dismissible per browser session; it returns next visit until they link.
 */
export async function LinkPromptBanner() {
  const user = await getCurrentUser();
  if (!user) return null;
  const link = await prisma.minecraftLink.findUnique({ where: { userId: user.id }, select: { status: true } });
  if (link?.status === "ACTIVE") return null;

  return (
    <DismissibleBanner storageKey="gs-link-prompt">
      <div className="bg-[var(--gf-primary-soft)] border-b border-[var(--gf-border)]">
        <div className="max-w-6xl mx-auto px-4 py-2.5 pr-8 flex items-center justify-between gap-3 flex-wrap text-sm">
          <span className="text-[var(--gf-primary-dark)] font-medium">
            One more step: link your Minecraft account so you can add funds, subscribe to writers, and start your
            own publication.
          </span>
          <Link href="/link" className="gf-btn gf-btn-primary text-sm px-3! py-1.5!">
            Link Minecraft
          </Link>
        </div>
      </div>
    </DismissibleBanner>
  );
}
