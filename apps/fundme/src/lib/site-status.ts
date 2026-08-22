// Client-safe constants + pure helpers for the site-wide shutdown ("Site control").
// No server-only imports here so this can be pulled into client components.

export const DEFAULT_SHUTDOWN_HEADLINE = "We'll be right back";
export const DEFAULT_SHUTDOWN_MESSAGE =
  "GnomeFundMe is offline for maintenance right now. Please check back soon.";
export const DEFAULT_SHUTDOWN_BG = "#0b0b0d";

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
/** Native <input type="color"> only emits 6-digit hex; use this to guard its value. */
export const VALID_HEX6 = /^#[0-9a-fA-F]{6}$/;

/** Coerce an admin-supplied colour to a safe hex string, or fall back to the default. */
export function normalizeBgColor(input: string | null | undefined): string {
  const v = (input ?? "").trim();
  return HEX.test(v) ? v : DEFAULT_SHUTDOWN_BG;
}

// --- Payments-paused mode (softer switch: blocks Treasury cash-in/out only) ---

export const DEFAULT_PAYMENTS_MESSAGE =
  "Payments are paused right now - deposits and withdrawals are temporarily unavailable. You can still browse and back campaigns as normal.";

/** Error string shown in money forms when a deposit/withdrawal is attempted while paused. */
export const PAYMENTS_PAUSED_ERROR =
  "Payments are temporarily paused - deposits and withdrawals are unavailable right now. Please try again later.";

// --- Automatic Treasury-down lock (worker-toggled when the DCAPI Treasury is unreachable) ---

export const TREASURY_DOWN_MESSAGE =
  "TreasuryAPI is currently unavailable. Withdrawals, Deposits and Verification payments have still been recorded and will be reconciled when the API is available again.";
