import "@/lib/server-guard";

/**
 * Server-only typed environment access. Importing this from a client component
 * will fail the build (via `server-only`), which is exactly what we want - the
 * DCAPI business token must never reach the browser.
 */

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

function optional(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v : fallback;
}

export const env = {
  databaseUrl: () => required("DATABASE_URL"),

  // DCAPI / Treasury
  dcapiBaseUrl: () => optional("DCAPI_BASE_URL", "https://api.democracycraft.net/economy"),
  dcapiBusinessToken: () => required("DCAPI_BUSINESS_TOKEN"),

  // Firm identity (GnomeFundMe - firm 2099, account 107024)
  firmName: () => optional("FIRM_NAME", "GnomeFundMe"),
  firmAccountId: () => Number(optional("FIRM_ACCOUNT_ID", "107024")),

  // Reporting-entity identity, printed on the filed financial statements. Defaults
  // are GnomeFundMe's real registered identity (tax id = the Redmont firm
  // registration number 2099, confirmed via GET /firms/me; HQ address c028), and
  // can be overridden per-environment. The statements show a "(not set)"
  // placeholder only if a value is ever blanked.
  orgLegalName: () => optional("ORG_LEGAL_NAME", "GnomeFundMe"),
  orgTaxId: () => optional("ORG_TAX_ID", "2099"),
  orgAddress: () => optional("ORG_ADDRESS", "c028"),
  orgJurisdiction: () => optional("ORG_JURISDICTION", "Redmont"),

  // When "true", new campaigns start as PENDING_REVIEW until an admin approves.
  requireCampaignApproval: () =>
    (process.env.REQUIRE_CAMPAIGN_APPROVAL ?? "").trim().toLowerCase() === "true",

  // Minecraft UUIDs auto-granted ADMIN when their account links (comma-separated)
  adminMcUuids: () =>
    (process.env.ADMIN_MC_UUIDS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

  // Minecraft UUIDs rooted as SUPER_ADMIN (the owner). Comma-separated, normally
  // just one. Takes precedence over ADMIN_MC_UUIDS. This is the SOLE source of the
  // unremovable owner role: the in-app admin panel can never grant or revoke it.
  // MUST be set on the WORKER service too (the role reconcile runs in the worker).
  superAdminMcUuids: () =>
    (process.env.SUPER_ADMIN_MC_UUIDS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

  // Poller
  pollIntervalMs: () => Number(optional("POLL_INTERVAL_MS", "4000")),

  // --- Minimize-custody / balance-tax controls ---
  // How long an unspent USER wallet balance may sit before the worker auto-returns it to the
  // player's linked Minecraft account. Default 1 hour.
  walletHoldMs: () => Number(optional("WALLET_HOLD_MS", "3600000")),
  // Automatic drawdown of firm float (FEE + OPERATING) to the owner's linked MC account, keeping
  // the taxable firm balance near the buffer. Default OFF until configured.
  firmSweepEnabled: () => (process.env.FIRM_SWEEP_ENABLED ?? "").trim().toLowerCase() === "true",
  // Amount to leave in OPERATING after a sweep. Default "0.00" (sweep to zero). Raise it to
  // cushion an out-of-band firm outflow/clawback; no code change needed.
  firmSweepBuffer: () => optional("FIRM_SWEEP_BUFFER", "0.00"),
  // Don't sweep when the withdrawable firm amount is below this (avoids dust sweeps each cycle).
  firmSweepMin: () => optional("FIRM_SWEEP_MIN", "1.00"),
  // Case-insensitive substring identifying the recurring server balance-tax debit in a firm
  // posting's memo (live memo: "Weekly Corporate Balance Tax"). Such a debit is apportioned
  // pro-rata across held funds instead of being mirrored onto OPERATING.
  balanceTaxMemo: () => optional("BALANCE_TAX_MEMO", "balance tax").toLowerCase(),

  // --- GnomePay coordinator integration (read-only, additive, default OFF) ---
  // Master switch for the read-only export endpoint GnomePay calls. When unset or
  // not "true", the endpoint returns 404 (inert) - deploying it changes nothing.
  gnomepayExportEnabled: () =>
    (process.env.GNOMEPAY_EXPORT_ENABLED ?? "").trim().toLowerCase() === "true",
  // Shared service secret GnomePay must present as `Authorization: Bearer <token>`.
  // Empty => the endpoint 503s even when enabled (mis-config guard). Also used as
  // the bearer this site presents when calling GnomePay (same shared secret).
  gnomepayServiceToken: () => (process.env.GNOMEPAY_SERVICE_TOKEN ?? "").trim(),
  // Base URL of the GnomePay coordinator (this site -> GnomePay calls).
  gnomepayBaseUrl: () => (process.env.GNOMEPAY_BASE_URL ?? "").trim(),
  // Master switch for consulting GnomePay on the link page (cross-site link reuse).
  // Default off -> the link page behaves exactly as before (micro-deposit only).
  gnomepayLinkSyncEnabled: () =>
    (process.env.GNOMEPAY_LINK_SYNC_ENABLED ?? "").trim().toLowerCase() === "true",
};
