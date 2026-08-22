import Link from "next/link";
import { DISCORD_INVITE, SIBLING_SITES } from "@/lib/estate";
import { HideOnAdmin } from "@/components/hide-on-admin";

/**
 * Estate cross-links for every player page. The admin console renders its own
 * .adm shell, so the footer opts out via the client-side HideOnAdmin gate (a
 * request-header check here went stale on soft navigation and leaked the
 * footer into /admin); /ads/unit is a route handler and never passes through
 * the layout.
 */
export function SiteFooter() {
  return (
    <HideOnAdmin>
      <footer className="mt-auto border-t border-[color:var(--gf-border)]">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-6 text-sm text-[color:var(--gf-muted)] sm:px-6">
          <Link
            href="/terms"
            className="transition-colors hover:text-[color:var(--gf-text)]"
          >
            Terms
          </Link>
          <Link
            href="/privacy"
            className="transition-colors hover:text-[color:var(--gf-text)]"
          >
            Privacy
          </Link>
          {SIBLING_SITES.map((site) => (
            <a
              key={site.href}
              href={site.href}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[color:var(--gf-text)]"
            >
              {site.name} ↗
            </a>
          ))}
          <a
            href={DISCORD_INVITE}
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-[color:var(--gf-text)]"
          >
            Discord ↗
          </a>
        </div>
      </footer>
    </HideOnAdmin>
  );
}
