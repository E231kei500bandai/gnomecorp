import Link from "next/link";
import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getUserBalance } from "@/lib/ledger";
import { toMoneyString } from "@/lib/money";
import { McHead } from "@/components/mc-head";
import { signOutAction } from "@/lib/actions/auth";
import { getUnreadCount } from "@/lib/notifications";
import { SubmitButton } from "@/components/submit-button";
import { MobileMenu } from "@/components/mobile-menu";
import { HeaderLink } from "@/components/header-link";
import { LiveBalance, LiveUnreadBadge } from "@/components/header-status";
import { isSiteAdmin } from "@/lib/rbac";
import { Emoji } from "@/components/emoji";
import { EstateMenu } from "@/components/estate-menu";
import { DISCORD_INVITE, SIBLING_SITES } from "@/lib/estate";

export async function SiteHeader() {
  const user = await getCurrentUser();
  const [balance, link, unread] = user
    ? await Promise.all([
        getUserBalance(user.id).then(toMoneyString),
        prisma.minecraftLink.findUnique({
          where: { userId: user.id },
          select: { status: true, playerName: true, uuid: true },
        }),
        getUnreadCount(user.id),
      ])
    : [null, null, 0];
  const linked = link?.status === "ACTIVE";

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--gf-border)] bg-[var(--gf-surface)]/95 backdrop-blur relative">
      <div className="w-full px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-x-3 gap-y-2 flex-wrap min-w-0">
          <Link href="/" className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-[var(--gf-primary)]">
            <span className="text-2xl leading-none"><Emoji e="🍄" /></span>
            <span className="gf-serif">Gnomestack</span>
          </Link>

          {/* Full nav collapses into the mobile menu below sm. */}
          <nav className="hidden sm:flex items-center gap-1 text-sm flex-wrap">
            {!user && <HeaderLink href="/">Discover</HeaderLink>}
            {!user && <HeaderLink href="/posts">Posts</HeaderLink>}
            {!user && <HeaderLink href="/leaderboard">Top publications</HeaderLink>}
            {!user && <HeaderLink href="/about">About</HeaderLink>}
            {user && <HeaderLink href="/inbox">Inbox</HeaderLink>}
            {user && <HeaderLink href="/library">Library</HeaderLink>}
            {user && <HeaderLink href="/posts">Posts</HeaderLink>}
            {user && <HeaderLink href="/leaderboard">Top publications</HeaderLink>}
            {user && <HeaderLink href="/dashboard">Studio</HeaderLink>}
            {user && !linked && <HeaderLink href="/link">Link MC</HeaderLink>}
            {isSiteAdmin(user?.role) && (
              <HeaderLink href="/admin" accent>
                Admin
              </HeaderLink>
            )}
          </nav>

          <form action="/" method="get" className="hidden md:block">
            <input
              name="q"
              placeholder="Search"
              aria-label="Search publications and posts"
              className="gf-input text-sm! py-1.5! w-36 lg:w-44"
              autoComplete="off"
            />
          </form>

          <span className="hidden sm:inline-flex">
            <EstateMenu />
          </span>
          <span className="hidden sm:inline-flex">
            <DiscordPill />
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {user ? (
            <>
              <Link href="/write" className="gf-btn gf-btn-primary text-sm">
                <Emoji e="✍" /> Write
              </Link>
              <Link
                href="/wallet"
                className="flex items-center gap-1.5 rounded-full border border-[var(--gf-border-2)] bg-[var(--gf-surface)] px-3 py-1.5 text-sm font-semibold transition-colors hover:border-[var(--gf-primary)]"
                title="Your wallet"
              >
                <span className="text-[var(--gf-muted)] hidden sm:inline">Wallet</span>
                <LiveBalance initial={balance ?? "0"} />
              </Link>
              <Link
                href="/notifications"
                className="relative flex items-center px-1"
                title="Notifications"
                aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
              >
                <span className="text-lg leading-none" aria-hidden><Emoji e="🔔" /></span>
                <LiveUnreadBadge initial={unread} />
              </Link>
              <Link href="/settings" className="hidden items-center sm:flex" title="Settings & cosmetics" aria-label="Settings">
                {linked && link ? (
                  <McHead uuid={link.uuid} name={link.playerName} size={24} />
                ) : (
                  <span className="text-lg leading-none" aria-hidden>
                    <Emoji e="⚙" />
                  </span>
                )}
              </Link>
              <span className="hidden sm:block">
                <form action={signOutAction}>
                  <SubmitButton variant="plain" className="text-sm! px-3! py-1.5!">
                    Sign out
                  </SubmitButton>
                </form>
              </span>
              <MobileMenu>
                <MenuSearch />
                <MenuLink href="/inbox">Inbox</MenuLink>
                <MenuLink href="/library">Library</MenuLink>
                <MenuLink href="/posts">Browse posts</MenuLink>
                <MenuLink href="/leaderboard">Top publications</MenuLink>
                <MenuLink href="/dashboard">Studio</MenuLink>
                {!linked && <MenuLink href="/link">Link Minecraft</MenuLink>}
                <MenuLink href="/settings">Settings</MenuLink>
                {isSiteAdmin(user.role) && <MenuLink href="/admin">Admin</MenuLink>}
                <MenuDivider />
                {SIBLING_SITES.map((site) => (
                  <MenuLink key={site.href} href={site.href} external>
                    <Emoji e={site.emoji} /> {site.name} ↗
                  </MenuLink>
                ))}
                <MenuLink href={DISCORD_INVITE} external>
                  Discord ↗
                </MenuLink>
                <MenuDivider />
                <form action={signOutAction} className="py-1">
                  <SubmitButton variant="plain" className="text-sm! px-3! py-1.5! w-full!">
                    Sign out
                  </SubmitButton>
                </form>
              </MobileMenu>
            </>
          ) : (
            <>
              <Link href="/signin" className="gf-btn gf-btn-primary text-sm">
                Sign in
              </Link>
              <MobileMenu>
                <MenuSearch />
                <MenuLink href="/">Discover</MenuLink>
                <MenuLink href="/posts">Browse posts</MenuLink>
                <MenuLink href="/leaderboard">Top publications</MenuLink>
                <MenuLink href="/about">How it works</MenuLink>
                <MenuDivider />
                {SIBLING_SITES.map((site) => (
                  <MenuLink key={site.href} href={site.href} external>
                    <Emoji e={site.emoji} /> {site.name} ↗
                  </MenuLink>
                ))}
                <MenuLink href={DISCORD_INVITE} external>
                  Discord ↗
                </MenuLink>
              </MobileMenu>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function MenuLink({ href, children, external }: { href: string; children: ReactNode; external?: boolean }) {
  const cls = "block rounded-lg px-3 py-2 font-medium hover:bg-[var(--gf-surface-2)]";
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={cls}>
      {children}
    </Link>
  );
}

function MenuDivider() {
  return <div className="border-t border-[var(--gf-border)] my-1" />;
}

/** Search row for the mobile menu - phones have no header search box. */
function MenuSearch() {
  return (
    <form action="/" method="get" className="px-1 pb-2">
      <input
        name="q"
        placeholder="Search publications and posts"
        aria-label="Search publications and posts"
        className="gf-input text-sm! w-full"
        autoComplete="off"
      />
    </form>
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
      <span className="hidden sm:inline">Discord</span>
    </a>
  );
}
