import Link from "next/link";
import { Emoji } from "@/components/emoji";
import { SiteHeader } from "@/components/site-header";
import { AdUnit } from "@/components/ads/ad-unit";
import { LinkPromptBanner } from "@/components/link-prompt-banner";
import { getCurrentUser } from "@/lib/auth";
import { isSiteAdmin } from "@/lib/rbac";
import { isLockedOut, isBanned } from "@/lib/moderation";
import { prisma } from "@/lib/db";
import { getSiteStatus, getPaymentsStatus, getTopMedia } from "@/lib/site-settings";
import { MaintenanceScreen } from "@/components/maintenance-screen";
import { AccountLockoutScreen } from "@/components/account-lockout-screen";
import { PaymentsBanner } from "@/components/payments-banner";
import { FeaturedMediaTop } from "@/components/featured-media-top";
import { DISCORD_INVITE, SIBLING_SITES } from "@/lib/estate";

/** Player-facing chrome: site header, content, footer. */
export default async function SiteLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Site-wide shutdown takes precedence: a non-admin visitor sees the lockout
  // instead of any page. Admins keep full access so they can lift it.
  const [user, status, payments, topMedia] = await Promise.all([
    getCurrentUser(),
    getSiteStatus(),
    getPaymentsStatus(),
    getTopMedia(),
  ]);
  if (status.shutdown && !isSiteAdmin(user?.role)) {
    return <MaintenanceScreen headline={status.headline} message={status.message} bgColor={status.bgColor} />;
  }

  // A suspended/banned account is locked out of the entire site (reading included).
  // Admins are never moderated (the action refuses it), but guard anyway so an admin
  // can never be locked out of their own panel through the player site.
  if (user && isLockedOut(user.moderation) && !isSiteAdmin(user.role)) {
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { moderationReason: true } });
    return <AccountLockoutScreen banned={isBanned(user.moderation)} reason={row?.moderationReason ?? null} />;
  }

  return (
    <>
      <a href="#main" className="gf-skip">
        Skip to content
      </a>
      {topMedia.enabled && topMedia.url && (
        <FeaturedMediaTop
          url={topMedia.url}
          type={topMedia.type}
          alt={topMedia.alt}
          link={topMedia.link}
          autoplay={topMedia.autoplay}
          loop={topMedia.loop}
        />
      )}
      {payments.paused && <PaymentsBanner message={payments.message} />}
      <SiteHeader />
      <LinkPromptBanner />
      <AdUnit slot="header" />
      <main id="main" className="flex-1 w-full">{children}</main>
      <AdUnit slot="footer" />
      <SiteFooter />
    </>
  );
}

function SiteFooter() {
  return (
    <footer className="border-t border-[var(--gf-border)] bg-[var(--gf-surface)] mt-16">
      <div className="max-w-6xl mx-auto px-4 py-8 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between text-sm text-[var(--gf-muted)]">
        <div className="flex items-center gap-2 font-bold text-[var(--gf-primary)]">
          <Emoji e="🍄" /> <span className="gf-serif">Gnomestack</span>
        </div>
        <nav className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/" className="hover:text-[var(--gf-text)]">
            Discover
          </Link>
          <Link href="/start" className="hover:text-[var(--gf-text)]">
            Start a publication
          </Link>
          <Link href="/leaderboard" className="hover:text-[var(--gf-text)]">
            Top publications
          </Link>
          <Link href="/about" className="hover:text-[var(--gf-text)]">
            How it works
          </Link>
          <Link href="/terms" className="hover:text-[var(--gf-text)]">
            Terms
          </Link>
          <Link href="/privacy" className="hover:text-[var(--gf-text)]">
            Privacy
          </Link>
          {SIBLING_SITES.map((site) => (
            <a
              key={site.href}
              href={site.href}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-[var(--gf-text)]"
            >
              {site.name} ↗
            </a>
          ))}
          <a
            href={DISCORD_INVITE}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-[var(--gf-text)]"
          >
            Discord ↗
          </a>
        </nav>
        <p className="text-xs text-[var(--gf-faint)]">
          A GnomeCorp venture · DemocracyCraft server currency only · no platform fee ·{" "}
          <a
            href="https://github.com/jdecked/twemoji"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-[var(--gf-text)]"
          >
            Emoji by Twemoji
          </a>
          , CC-BY 4.0
        </p>
      </div>
    </footer>
  );
}
