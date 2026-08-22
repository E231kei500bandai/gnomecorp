import Link from "next/link";
import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getUserBalance } from "@/lib/ledger";
import { formatMoney, toMoneyString } from "@/lib/money";
import { McHead } from "@/components/mc-head";
import { signOutAction } from "@/lib/actions/auth";
import { SubmitButton } from "@/components/submit-button";
import { isSiteAdmin } from "@/lib/rbac";
import { EstateMenu } from "@/components/estate-menu";
import { DISCORD_INVITE } from "@/lib/estate";

export async function SiteHeader() {
  const user = await getCurrentUser();
  const [balance, link] = user
    ? await Promise.all([
        getUserBalance(user.id).then(toMoneyString),
        prisma.minecraftLink.findUnique({
          where: { userId: user.id },
          select: { status: true, playerName: true, uuid: true },
        }),
      ])
    : [null, null];
  const linked = link?.status === "ACTIVE";

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--gf-border)] bg-[var(--gf-surface)]/95 backdrop-blur">
      <div className="w-full px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-x-3 gap-y-2 flex-wrap min-w-0">
        <Link href="/" className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-[var(--gf-primary)]">
          <span className="text-2xl leading-none">🍄</span>
          GnomeFundMe
        </Link>

        <nav className="flex items-center gap-1 text-sm flex-wrap">
          <HeaderLink href="/leaderboard">Leaderboard</HeaderLink>
          {user && <HeaderLink href="/dashboard/contributions">Giving</HeaderLink>}
          {user && <HeaderLink href="/dashboard">Campaigns</HeaderLink>}
          {user && !linked && <HeaderLink href="/link">Link MC</HeaderLink>}
          {isSiteAdmin(user?.role) && (
            <HeaderLink href="/admin" accent>
              Admin
            </HeaderLink>
          )}
        </nav>

        <EstateMenu />

        <DiscordPill />
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {user ? (
            <>
              <Link href="/start" className="gf-btn gf-btn-primary text-sm" title="Start a campaign">
                Start
              </Link>
              <Link
                href="/wallet"
                className="flex items-center gap-1.5 rounded-full border border-[var(--gf-border-2)] bg-[var(--gf-surface)] px-3 py-1.5 text-sm font-semibold transition-colors hover:border-[var(--gf-primary)]"
                title="Your wallet"
              >
                <span className="text-[var(--gf-muted)]">Wallet</span>
                <span className="tabular-nums text-[var(--gf-primary-dark)]">${formatMoney(balance ?? "0")}</span>
              </Link>
              <Link href="/settings" className="hidden items-center sm:flex" title="Settings & cosmetics">
                {linked && link ? (
                  <McHead uuid={link.uuid} name={link.playerName} size={24} />
                ) : (
                  <span className="text-lg leading-none" aria-label="Settings">
                    ⚙
                  </span>
                )}
              </Link>
              <form action={signOutAction}>
                <SubmitButton variant="plain" className="text-sm! px-3! py-1.5!">
                  Sign out
                </SubmitButton>
              </form>
            </>
          ) : (
            <Link href="/signin" className="gf-btn gf-btn-primary text-sm">
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

function HeaderLink({ href, children, accent }: { href: string; children: ReactNode; accent?: boolean }) {
  return (
    <Link
      href={href}
      className={`rounded-full px-2.5 py-1.5 font-medium transition-colors hover:bg-[var(--gf-surface-2)] ${
        accent ? "text-[var(--gf-accent-ink)]" : "text-[var(--gf-text)]"
      }`}
    >
      {children}
    </Link>
  );
}

/** GnomeCorp community Discord, the shared server across all GnomeCorp sites. */
function DiscordPill() {
  return (
    <a
      href={DISCORD_INVITE}
      target="_blank"
      rel="noopener noreferrer"
      title="Join the GnomeCorp Discord"
      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--gf-border)] px-2.5 py-1 text-xs font-medium text-[var(--gf-muted)] transition-colors hover:border-[var(--gf-primary)] hover:text-[var(--gf-text)]"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="text-[#5865F2]" aria-hidden>
        <path d="M20.317 4.369a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.6 12.6 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.099.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.891.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.331c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
      </svg>
      <span className="hidden xl:inline">Discord</span>
    </a>
  );
}
