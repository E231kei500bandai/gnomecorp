import Link from "next/link";
import { SiteHeader } from "@/components/site-header";
import { LinkPromptBanner } from "@/components/link-prompt-banner";
import { getCurrentUser } from "@/lib/auth";
import { getSiteStatus, getPaymentsStatus, getTopMedia } from "@/lib/site-settings";
import { isSiteAdmin } from "@/lib/rbac";
import { MaintenanceScreen } from "@/components/maintenance-screen";
import { SuspendedScreen } from "@/components/suspended-screen";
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
  // A suspended user stays signed in but is locked out of every player-facing page.
  if (user?.suspended) {
    return <SuspendedScreen reason={user.suspendedReason} />;
  }

  return (
    <>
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
      <main className="flex-1 w-full">{children}</main>
      <SiteFooter />
    </>
  );
}

function SiteFooter() {
  return (
    <footer className="border-t border-[var(--gf-border)] bg-[var(--gf-surface)] mt-16">
      <div className="max-w-6xl mx-auto px-4 py-8 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between text-sm text-[var(--gf-muted)]">
        <div className="flex items-center gap-2 font-bold text-[var(--gf-primary)]">
          <span>🍄</span> GnomeFundMe
        </div>
        <nav className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/" className="hover:text-[var(--gf-text)]">
            Discover
          </Link>
          <Link href="/start" className="hover:text-[var(--gf-text)]">
            Start a campaign
          </Link>
          <Link href="/about" className="hover:text-[var(--gf-text)]">
            How it works
          </Link>
          <Link href="/developers" className="hover:text-[var(--gf-text)]">
            API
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
          A GnomeCorp venture · DemocracyCraft server currency only · no platform fee
        </p>
      </div>
    </footer>
  );
}
