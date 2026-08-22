/**
 * The single site-key -> display-name map. Import this instead of redeclaring the
 * literal (it was duplicated across the wallet, orchestrator and admin pages).
 * Client-safe: no server-only imports.
 */

export type SiteLabelKey = "FUNDME" | "STACK";

export const SITE_LABEL: Record<string, string> = {
  FUNDME: "GnomeFundMe",
  STACK: "GnomeStack",
};

/** Reverse lookup, for legacy rows that stored only the display label. */
export function siteKeyForLabel(label: string | null | undefined): SiteLabelKey | null {
  if (label === SITE_LABEL.FUNDME) return "FUNDME";
  if (label === SITE_LABEL.STACK) return "STACK";
  return null;
}
