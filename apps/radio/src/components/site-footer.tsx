
/**
 * Estate cross-links, one quiet line under the radio. Kept inline rather than
 * imported from a shared estate module because radio is the fourth site and each
 * app carries its own copy of this list; when a domain moves, all four change
 * together.
 */
const SIBLING_SITES = [
  { name: "GnomeStack", href: "https://gnomestack.com" },
  { name: "GnomeFundMe", href: "https://gnomefundme.org" },
  { name: "GnomeStats", href: "https://www.gnomestats.com" },
  { name: "GnomePay", href: "https://gnomepay.org" },
];

const DISCORD_INVITE = "https://discord.gg/j2H5p62k8N";

export function SiteFooter() {
  return (
    <footer className="mt-auto">
      <div className="mx-auto flex w-full max-w-md flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 pb-5 text-xs text-[color:var(--gf-faint)]">
        {SIBLING_SITES.map((site) => (
          <a
            key={site.href}
            href={site.href}
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-[color:var(--gf-text)]"
          >
            {site.name}
          </a>
        ))}
        <a
          href={DISCORD_INVITE}
          target="_blank"
          rel="noopener noreferrer"
          className="transition-colors hover:text-[color:var(--gf-text)]"
        >
          Discord
        </a>
      </div>
    </footer>
  );
}
