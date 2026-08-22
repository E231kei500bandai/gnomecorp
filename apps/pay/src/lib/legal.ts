/**
 * Legal constants shared by the /terms and /privacy pages and the footer.
 * Client-safe (no server imports). Acceptance is by use of the site.
 */
export { TERMS, PRIVACY } from "@/lib/legal-content";
export type { LegalDocContent, LegalSection, LegalBlock } from "@/lib/legal-content";

export const LEGAL_VERSION = 2;
export const LEGAL_EFFECTIVE = "July 20, 2026";

/** Our Discord invite, the same one linked in the site header and footer. */
export { DISCORD_INVITE } from "@/lib/estate";
