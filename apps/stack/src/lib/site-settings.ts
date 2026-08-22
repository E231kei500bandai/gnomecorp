import { prisma } from "@/lib/db";
import {
  DEFAULT_PAYMENTS_MESSAGE,
  DEFAULT_SHUTDOWN_BG,
  DEFAULT_SHUTDOWN_HEADLINE,
  DEFAULT_SHUTDOWN_MESSAGE,
  PAYMENTS_PAUSED_ERROR,
  TREASURY_DOWN_MESSAGE,
  normalizeBgColor,
} from "@/lib/site-status";

export interface SiteStatus {
  shutdown: boolean;
  headline: string;
  message: string;
  bgColor: string;
}

/** The raw singleton row (or null if it was never configured). */
export async function getSiteSettings() {
  return prisma.siteSettings.findUnique({ where: { id: 1 } });
}

/** Resolved status with defaults applied, ready to render the lockout screen. */
export async function getSiteStatus(): Promise<SiteStatus> {
  const s = await getSiteSettings();
  return {
    shutdown: s?.shutdown ?? false,
    headline: s?.headline?.trim() || DEFAULT_SHUTDOWN_HEADLINE,
    message: s?.message?.trim() || DEFAULT_SHUTDOWN_MESSAGE,
    bgColor: normalizeBgColor(s?.bgColor),
  };
}

/** Reader awards/tips kill switch. On unless an admin turned it off. */
export async function areAwardsEnabled(): Promise<boolean> {
  const s = await prisma.siteSettings.findUnique({ where: { id: 1 }, select: { awardsEnabled: true } });
  return s?.awardsEnabled ?? true;
}

/** The DemocracyCraft news webhook: the URL an admin set in Site control, else the
 *  server default (ADMIN_DISCORD_WEBHOOK_URL). Null when neither is configured.
 *  Pushing a post to it relays the post into the server's #news channel. */
export async function getAdminWebhookUrl(): Promise<string | null> {
  const s = await prisma.siteSettings.findUnique({ where: { id: 1 }, select: { adminWebhookUrl: true } });
  return s?.adminWebhookUrl?.trim() || process.env.ADMIN_DISCORD_WEBHOOK_URL?.trim() || null;
}

// --- Payments-paused mode ---------------------------------------------------

/** Thrown by money flows (deposits/withdrawals/payouts) when payments are paused. */
export class PaymentsPausedError extends Error {
  constructor(message: string = PAYMENTS_PAUSED_ERROR) {
    super(message);
    this.name = "PaymentsPausedError";
  }
}

export interface PaymentsStatus {
  paused: boolean;
  message: string;
}

/** Resolved payments status with the default banner message applied. */
export async function getPaymentsStatus(): Promise<PaymentsStatus> {
  const s = await getSiteSettings();
  const manualPaused = s?.paymentsPaused ?? false;
  const treasuryDown = s?.treasuryDown ?? false;
  return {
    paused: manualPaused || treasuryDown,
    // A manual pause shows the admin's message; an automatic Treasury-down lock
    // (when not also manually paused) shows the Treasury-unavailable message.
    message: manualPaused
      ? s?.paymentsMessage?.trim() || DEFAULT_PAYMENTS_MESSAGE
      : treasuryDown
        ? TREASURY_DOWN_MESSAGE
        : DEFAULT_PAYMENTS_MESSAGE,
  };
}

/** Narrow read used by the money-flow guards (one indexed PK lookup). Treats an
 *  automatic Treasury-down lock the same as a manual pause - outbound sends would
 *  fail against a down Treasury anyway. */
export async function isPaymentsPaused(): Promise<boolean> {
  const s = await prisma.siteSettings.findUnique({
    where: { id: 1 },
    select: { paymentsPaused: true, treasuryDown: true },
  });
  return (s?.paymentsPaused ?? false) || (s?.treasuryDown ?? false);
}

/** Throw PaymentsPausedError if Treasury cash-in/out is currently paused. */
export async function assertPaymentsLive(): Promise<void> {
  if (await isPaymentsPaused()) throw new PaymentsPausedError();
}

// --- Featured media (top-of-site banner) ------------------------------------

export interface TopMedia {
  enabled: boolean;
  url: string | null;
  type: string | null;
  alt: string | null;
  link: string | null;
  autoplay: boolean;
  loop: boolean;
  isVideo: boolean;
}

/** Resolved featured-media block for the top of the site. `enabled` is true only
 *  when the admin toggled it on AND a file is set, so the layout can render it directly. */
export async function getTopMedia(): Promise<TopMedia> {
  const s = await getSiteSettings();
  const url = s?.topMediaUrl?.trim() || null;
  const type = s?.topMediaType?.trim() || null;
  return {
    enabled: (s?.topMediaEnabled ?? false) && !!url,
    url,
    type,
    alt: s?.topMediaAlt?.trim() || null,
    link: s?.topMediaLink?.trim() || null,
    autoplay: s?.topMediaAutoplay ?? true,
    loop: s?.topMediaLoop ?? true,
    isVideo: (type ?? "").startsWith("video/"),
  };
}

// --- Automatic Treasury-down lock --------------------------------------------

/**
 * Worker-only: set/clear the automatic Treasury-down flag. Returns true if the
 * flag actually changed (so the worker can log/audit the transition and avoid a
 * write every tick). Never touches the manual shutdown/payments toggles.
 */
export async function setTreasuryDown(down: boolean): Promise<boolean> {
  const s = await prisma.siteSettings.findUnique({ where: { id: 1 }, select: { treasuryDown: true } });
  if ((s?.treasuryDown ?? false) === down) return false;
  await prisma.siteSettings.upsert({
    where: { id: 1 },
    create: { id: 1, treasuryDown: down },
    update: { treasuryDown: down },
  });
  return true;
}
