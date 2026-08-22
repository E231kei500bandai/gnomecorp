/**
 * Shape of a single record from a site's read-only export endpoint
 * (GET /api/gnomepay/export). Kept in sync with each site's GnomePayExportItem.
 */
export interface ExportItem {
  siteUserId: string;
  discordId: string | null;
  mcUuid: string | null;
  mcName: string | null;
  linkStatus: string | null; // "ACTIVE" | "REVOKED" | null
  walletBalance: string; // canonical 2dp string ("0.00" when no wallet yet)
  mcLinkedAt: string | null; // ISO time the MC link was made on that site
}

export interface ExportResponse {
  site: string;
  items: ExportItem[];
  nextCursor: string | null;
}
