/**
 * The GnomeCorp estate. Every site links its siblings and the shared Discord
 * from its footer and menus. Each app (and the separate GnomeStats repo)
 * carries its own copy of this file; keep them in sync when a site is added
 * or a domain moves.
 */
export const DISCORD_INVITE = "https://discord.gg/j2H5p62k8N";

export const ESTATE = {
  stack: { name: "GnomeStack", href: "https://gnomestack.com", emoji: "📰" },
  fundme: { name: "GnomeFundMe", href: "https://gnomefundme.org", emoji: "💸" },
  stats: { name: "GnomeStats", href: "https://www.gnomestats.com", emoji: "📊" },
  pay: { name: "GnomePay", href: "https://gnomepay.org", emoji: "🪙" },
} as const;

/** Sibling sites this app links out to (every estate site but itself). */
export const SIBLING_SITES = [ESTATE.stack, ESTATE.fundme, ESTATE.stats];
