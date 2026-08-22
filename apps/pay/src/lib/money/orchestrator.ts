import "@/lib/server-guard";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { money } from "@/lib/money";
import { env, type SiteKey } from "@/lib/env";
import { SITE_LABEL, siteKeyForLabel } from "@/lib/sites/labels";
import { isCrossSitePaused } from "@/lib/settings";
import { notify } from "@/lib/ads/discord";

/**
 * Orchestrates estate money ops WITHOUT custody. GnomePay validates the acting
 * identity owns the wallet on a site, freezes an idempotency key, records a MoneyOp,
 * then calls the site's /api/gnomepay/moneyop endpoint (service-token authed). The
 * site runs its own reserve-then-send with its own treasury token. A retried op
 * reuses the frozen key so the site dedupes it (never a double send).
 *
 * Cross-site (Stack <-> FundMe) is two legs on the same rails: the source firm-pays
 * the destination firm (source's own transfer_firm), then the destination credits
 * the user (transfer_in). Both legs carry frozen keys; the reconcile pass re-drives
 * either leg idempotently.
 *
 * Error classification: network failures and HTTP 5xx/408/429 are TRANSIENT (the op
 * stays open and is re-driven); only other 4xx responses are terminal FAILED. Status
 * writes are guarded updateMany so a SENT or FAILED row is never resurrected by a
 * racing drive; only the explicit admin re-drive reopens a FAILED op.
 */

export type MoneyOpKind = "withdraw" | "transfer_player" | "transfer_firm";
const SITE_STATUSES = ["PENDING", "SENT", "FAILED", "NEEDS_RECONCILE"] as const;

/** Statuses a drive pass may still write over; SENT and FAILED are terminal. */
const OPEN_STATUSES = ["PENDING", "NEEDS_RECONCILE"] as const;

/** An op still unconfirmed past this age surfaces as NEEDS_RECONCILE, not PENDING. */
const GRACE_MS = 8 * 60_000;

/** The reconcile pass skips rows attempted this recently (the initiating web
 *  request may still be mid-drive; frozen keys make an overlap safe but pointless). */
const RETRY_SPACING_MS = 60_000;

/** Stuck-op alerting: one Discord notify per cooldown while open ops age past the threshold. */
const STUCK_AGE_MS = 15 * 60_000;
const STUCK_ALERT_COOLDOWN_MS = 6 * 60 * 60_000;
const STUCK_ALERT_KEY = "moneyops_stuck_alert_at";

const APP_BASE = (process.env.AUTH_URL || "https://gnomepay.org").replace(/\/+$/, "");

export interface InitiateInput {
  identityId: string;
  site: SiteKey;
  kind: MoneyOpKind;
  amount: string;
  toUuid?: string | null;
  toFirm?: string | null;
  toLabel?: string | null;
  ack: boolean;
  /** Stable per-armed-send token from the client; dedupes an accidental double-submit. */
  clientToken?: string | null;
}

export type InitiateResult = { ok: true; status: string } | { ok: false; error: string };

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && "code" in e && (e as { code?: string }).code === "P2002";
}

/**
 * Collapse an accidental double-submit. The client sends a stable token per armed
 * send, threaded into the unique idempotencyKey, so a second click loses the insert
 * race here instead of creating a duplicate op that races the same wallet balance.
 * That race is exactly what stranded a destination credit on 2026-07-09: two ops
 * fired ~1s apart, one settled its source leg while the other reported insufficient,
 * and the settled op was left terminal-FAILED. Returns the winning op's outcome so
 * the duplicate caller is idempotent rather than surfacing a spurious error; null
 * when the error was not a duplicate-key collision (the caller then rethrows).
 */
async function dedupeExisting(e: unknown, idempotencyKey: string): Promise<InitiateResult | null> {
  if (!isUniqueViolation(e)) return null;
  const existing = await prisma.moneyOp.findUnique({
    where: { idempotencyKey },
    select: { status: true, error: true },
  });
  if (!existing) return null;
  if (existing.status === "FAILED") return { ok: false, error: existing.error ?? "That transfer failed." };
  return { ok: true, status: existing.status };
}

function friendly(code: unknown, message: unknown): string {
  if (typeof message === "string" && message) return message;
  const map: Record<string, string> = {
    NOT_LINKED: "Link your Minecraft account first.",
    MIN_AMOUNT: "That amount is below the minimum.",
    COOLDOWN: "Please wait a moment and try again.",
    FIRM_NOT_FOUND: "No firm with that exact name exists.",
    NO_RECIPIENT: "Enter who to send to.",
    NO_FIRM: "Enter the firm name.",
    NOT_ACKNOWLEDGED: "You must confirm this transfer is final.",
    InsufficientFundsError: "You do not have enough balance for that.",
    GNOMEPAY_NOT_CONFIGURED: "That site is not set up for transfers yet.",
    NOT_FOUND: "That site is not set up for transfers yet.",
  };
  return (typeof code === "string" && map[code]) || "That transfer could not be completed.";
}

interface RawResult {
  ok: boolean;
  status?: string;
  error?: string;
  code?: string;
  transient?: boolean;
}

const TRANSIENT_HTTP = new Set([408, 429]);

/** POST a single money op to a site. Network failures and 5xx/408/429 are transient
 *  (never terminal); a site 5xx message is never passed through to the caller. */
async function rawMoneyOp(baseUrl: string, token: string, body: Record<string, unknown>): Promise<RawResult> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/gnomepay/moneyop`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      cache: "no-store",
      // A hung site connection must never stall the sequential worker loop (or a
      // wallet action); an abort classifies as transient NETWORK below, so the
      // frozen-key retry semantics are unchanged.
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = String(data.error ?? res.status);
      if (res.status >= 500 || TRANSIENT_HTTP.has(res.status)) {
        return { ok: false, transient: true, code, error: "The site could not process this right now." };
      }
      return { ok: false, code, error: friendly(data.error, data.message) };
    }
    const status = SITE_STATUSES.includes(data.status as (typeof SITE_STATUSES)[number]) ? (data.status as string) : "PENDING";
    return { ok: true, status, error: (data.error as string) ?? undefined };
  } catch (e) {
    console.error("[moneyops] site unreachable", e instanceof Error ? e.message : e);
    return { ok: false, transient: true, code: "NETWORK", error: "The site could not be reached." };
  }
}

/** The error string persisted on the row: presentable, with the code kept for triage. */
function storedError(r: RawResult): string | null {
  if (!r.error) return null;
  return r.transient && r.code ? `${r.error} (${r.code})` : r.error;
}

/** Guarded status write: only an open (non-terminal) row can be moved. Pass `error`
 *  explicitly (null clears it); omit it to leave the stored error untouched. */
async function setOpStatus(opId: string, status: string, error?: string | null): Promise<void> {
  await prisma.moneyOp.updateMany({
    where: { id: opId, status: { in: [...OPEN_STATUSES] } },
    data: error === undefined ? { status } : { status, error },
  });
}

/** Which open status a transiently-failed op lands in: PENDING inside the grace
 *  window (normal in-flight), NEEDS_RECONCILE once it has aged past it. */
function transientStatus(createdAt: Date): string {
  return Date.now() - createdAt.getTime() > GRACE_MS ? "NEEDS_RECONCILE" : "PENDING";
}

async function recordAttempt(opId: string): Promise<void> {
  await prisma.moneyOp.updateMany({
    where: { id: opId },
    data: { attempts: { increment: 1 }, lastAttemptAt: new Date() },
  });
}

async function siteUserId(identityId: string, site: SiteKey): Promise<string | null> {
  const link = await prisma.siteLink.findUnique({
    where: { identityId_site: { identityId, site } },
    select: { siteUserId: true },
  });
  return link?.siteUserId ?? null;
}

export async function initiateMoneyOp(input: InitiateInput): Promise<InitiateResult> {
  const sid = await siteUserId(input.identityId, input.site);
  if (!sid) return { ok: false, error: "You do not have a wallet on that site." };
  const cfg = env.siteConfig(input.site);
  if (!cfg) return { ok: false, error: "That site is not available right now." };

  const amount = money(input.amount).toFixed(2);
  const idempotencyKey = input.clientToken?.trim() || randomUUID();
  let op;
  try {
    op = await prisma.moneyOp.create({
      data: {
        identityId: input.identityId,
        site: input.site,
        kind: input.kind,
        amount,
        status: "PENDING",
        toUuid: input.toUuid ?? null,
        toFirm: input.toFirm ?? null,
        toLabel: input.toLabel ?? null,
        idempotencyKey,
        attempts: 1,
        lastAttemptAt: new Date(),
      },
    });
  } catch (e) {
    const dup = await dedupeExisting(e, idempotencyKey);
    if (dup) return dup;
    throw e;
  }

  const r = await rawMoneyOp(cfg.baseUrl, cfg.serviceToken, {
    siteUserId: sid,
    kind: input.kind,
    amount,
    toUuid: input.toUuid ?? undefined,
    toFirm: input.toFirm ?? undefined,
    ackIrreversible: input.ack,
    idempotencyKey,
  });
  return finishSingle({ id: op.id, createdAt: op.createdAt }, r);
}

async function finishSingle(op: { id: string; createdAt: Date }, r: RawResult): Promise<InitiateResult> {
  if (!r.ok) {
    if (r.transient) {
      await setOpStatus(op.id, transientStatus(op.createdAt), storedError(r));
      return { ok: false, error: "We could not confirm that transfer. If money left your balance we will reconcile it shortly." };
    }
    await setOpStatus(op.id, "FAILED", storedError(r));
    return { ok: false, error: r.error ?? "That transfer failed." };
  }
  const status = r.status ?? "PENDING";
  await setOpStatus(op.id, status, r.error ?? null);
  if (status === "FAILED") return { ok: false, error: r.error || "The transfer failed and your balance was refunded." };
  return { ok: true, status };
}

/** GET the destination site's firm identity so we can route the source leg into it. */
async function getSiteFirm(site: SiteKey): Promise<{ firmName: string } | null> {
  const cfg = env.siteConfig(site);
  if (!cfg) return null;
  try {
    const res = await fetch(`${cfg.baseUrl.replace(/\/+$/, "")}/api/gnomepay/firm-account`, {
      headers: { authorization: `Bearer ${cfg.serviceToken}` },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { firmName?: string };
    return data.firmName ? { firmName: data.firmName } : null;
  } catch {
    return null;
  }
}

export interface CrossSiteInput {
  identityId: string;
  fromSite: SiteKey;
  toSite: SiteKey;
  amount: string;
  /** Stable per-armed-send token from the client; dedupes an accidental double-submit. */
  clientToken?: string | null;
}

export async function crossSiteTransfer(input: CrossSiteInput): Promise<InitiateResult> {
  // Env master flag plus the admin kill switch. Either only refuses NEW ops; the
  // reconcile pass keeps settling ops already in flight.
  if ((process.env.CROSS_SITE_ENABLED ?? "").trim().toLowerCase() !== "true") {
    return { ok: false, error: "Cross-site transfers are temporarily paused for maintenance." };
  }
  if (await isCrossSitePaused()) {
    return { ok: false, error: "Cross-site transfers are temporarily paused for maintenance." };
  }
  if (input.fromSite === input.toSite) return { ok: false, error: "Pick two different sites." };
  const fromSid = await siteUserId(input.identityId, input.fromSite);
  const toSid = await siteUserId(input.identityId, input.toSite);
  if (!fromSid) return { ok: false, error: "You do not have a wallet on the source site." };
  if (!toSid) return { ok: false, error: "You do not have a wallet on the destination site." };
  const fromCfg = env.siteConfig(input.fromSite);
  const toCfg = env.siteConfig(input.toSite);
  if (!fromCfg || !toCfg) return { ok: false, error: "One of those sites is not available right now." };
  const destFirm = await getSiteFirm(input.toSite);
  if (!destFirm) return { ok: false, error: "Cross-site transfers are not enabled yet." };

  const amount = money(input.amount).toFixed(2);
  const idempotencyKey = input.clientToken?.trim() || randomUUID();
  let op;
  try {
    op = await prisma.moneyOp.create({
      data: {
        identityId: input.identityId,
        site: input.fromSite,
        kind: "cross_site",
        amount,
        status: "PENDING",
        toFirm: destFirm.firmName,
        toSite: input.toSite,
        toLabel: SITE_LABEL[input.toSite] ?? input.toSite,
        idempotencyKey,
        attempts: 1,
        lastAttemptAt: new Date(),
      },
    });
  } catch (e) {
    const dup = await dedupeExisting(e, idempotencyKey);
    if (dup) return dup;
    throw e;
  }
  return runCrossLegs(
    { id: op.id, createdAt: op.createdAt },
    input.fromSite,
    input.toSite,
    fromSid,
    toSid,
    amount,
    destFirm.firmName,
    op.idempotencyKey,
  );
}

async function runCrossLegs(
  op: { id: string; createdAt: Date },
  fromSite: SiteKey,
  toSite: SiteKey,
  fromSid: string,
  toSid: string,
  amount: string,
  destFirm: string,
  key: string,
): Promise<InitiateResult> {
  const fromCfg = env.siteConfig(fromSite)!;
  const toCfg = env.siteConfig(toSite)!;

  // Leg 1: source firm-pays the destination firm.
  const out = await rawMoneyOp(fromCfg.baseUrl, fromCfg.serviceToken, {
    siteUserId: fromSid,
    kind: "transfer_firm",
    amount,
    toFirm: destFirm,
    ackIrreversible: true,
    idempotencyKey: `${key}-out`,
  });
  if (!out.ok) {
    if (out.transient) {
      await setOpStatus(op.id, transientStatus(op.createdAt), storedError(out));
      return { ok: false, error: "We could not confirm the transfer. It will reconcile shortly." };
    }
    await setOpStatus(op.id, "FAILED", storedError(out));
    return { ok: false, error: out.error ?? "That transfer failed." };
  }
  if (out.status === "FAILED") {
    await setOpStatus(op.id, "FAILED", out.error ?? null);
    return { ok: false, error: out.error || "The transfer failed and your balance was refunded." };
  }
  if (out.status !== "SENT") {
    // Still pending on the source; do NOT credit yet. Reconcile will re-drive.
    const next = transientStatus(op.createdAt);
    await setOpStatus(op.id, next);
    return { ok: true, status: next };
  }

  // Leg 2: money is now in the destination firm; credit the user there. Leg 1 is
  // settled, so a failure here is NEVER terminal: the op stays open until leg 2 lands.
  const inn = await rawMoneyOp(toCfg.baseUrl, toCfg.serviceToken, {
    siteUserId: toSid,
    kind: "transfer_in",
    amount,
    ref: op.id,
    idempotencyKey: `${key}-in`,
  });
  if (!inn.ok || inn.status !== "SENT") {
    const next = transientStatus(op.createdAt);
    await setOpStatus(op.id, next, inn.ok ? undefined : storedError(inn));
    return { ok: true, status: next };
  }
  await setOpStatus(op.id, "SENT", null);
  return { ok: true, status: "SENT" };
}

type OpRow = NonNullable<Awaited<ReturnType<typeof prisma.moneyOp.findUnique>>>;

/**
 * Drive one open op end to end (the frozen key makes a replay safe). Returns null
 * without touching the row when a prerequisite is missing (no site link, missing
 * destination, unconfigured site); such rows age into the stuck alert.
 */
async function driveOp(op: OpRow): Promise<InitiateResult | null> {
  const fromSite = op.site as SiteKey;
  const fromSid = await siteUserId(op.identityId, fromSite);
  if (!fromSid) return null;

  if (op.kind === "cross_site") {
    const toSite = (op.toSite as SiteKey | null) ?? siteKeyForLabel(op.toLabel);
    const toSid = toSite ? await siteUserId(op.identityId, toSite) : null;
    if (!toSite || !toSid || !op.toFirm) return null;
    if (!env.siteConfig(fromSite) || !env.siteConfig(toSite)) return null;
    await recordAttempt(op.id);
    return runCrossLegs(
      { id: op.id, createdAt: op.createdAt },
      fromSite,
      toSite,
      fromSid,
      toSid,
      op.amount.toFixed(2),
      op.toFirm,
      op.idempotencyKey,
    );
  }

  const cfg = env.siteConfig(fromSite);
  if (!cfg) return null;
  await recordAttempt(op.id);
  const r = await rawMoneyOp(cfg.baseUrl, cfg.serviceToken, {
    siteUserId: fromSid,
    kind: op.kind,
    amount: op.amount.toFixed(2),
    toUuid: op.toUuid ?? undefined,
    toFirm: op.toFirm ?? undefined,
    ackIrreversible: true,
    idempotencyKey: op.idempotencyKey,
  });
  return finishSingle({ id: op.id, createdAt: op.createdAt }, r);
}

/** Re-drive interrupted ops (worker). Sites dedupe on the frozen keys. */
export async function reconcileMoneyOps(): Promise<number> {
  const attemptCutoff = new Date(Date.now() - RETRY_SPACING_MS);
  const stuck = await prisma.moneyOp.findMany({
    where: {
      status: { in: [...OPEN_STATUSES] },
      OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: attemptCutoff } }],
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  let n = 0;
  for (const op of stuck) {
    const r = await driveOp(op);
    if (r) n++;
  }
  await alertStuckOps();
  return n;
}

/**
 * Explicit admin re-drive of a FAILED or NEEDS_RECONCILE op on the frozen key.
 * The ONLY path that reopens a terminal FAILED row; a SENT op is never re-sent.
 */
export async function redriveMoneyOp(opId: string): Promise<InitiateResult> {
  const op = await prisma.moneyOp.findUnique({ where: { id: opId } });
  if (!op) return { ok: false, error: "No such op." };
  if (op.status === "SENT") return { ok: false, error: "Already sent. A sent op is never re-driven." };
  if (op.status !== "FAILED" && op.status !== "NEEDS_RECONCILE") {
    return { ok: false, error: "Only failed or reconciling ops can be re-driven." };
  }
  if (op.status === "FAILED") {
    // Reopening also clears any acknowledgment, so a repeat failure resurfaces in the queue.
    const reopened = await prisma.moneyOp.updateMany({
      where: { id: opId, status: "FAILED" },
      data: { status: "NEEDS_RECONCILE", acknowledgedAt: null, acknowledgedBy: null },
    });
    if (reopened.count === 0) return { ok: false, error: "That op just changed. Reload and check its status." };
    op.status = "NEEDS_RECONCILE";
  }
  const r = await driveOp(op);
  if (!r) return { ok: false, error: "This op cannot be driven: missing site link, destination or site config." };
  if (r.ok) return r;
  const fresh = await prisma.moneyOp.findUnique({ where: { id: opId }, select: { status: true } });
  if (fresh && (OPEN_STATUSES as readonly string[]).includes(fresh.status)) {
    return { ok: true, status: fresh.status };
  }
  return r;
}

/**
 * One Discord notify (per cooldown) when open ops have aged past the stuck
 * threshold. The last-alert marker is a plain AppSetting row (not setSetting,
 * which audits every write). Best-effort: never breaks the reconcile pass.
 */
async function alertStuckOps(): Promise<void> {
  try {
    const ageCutoff = new Date(Date.now() - STUCK_AGE_MS);
    const where = { status: { in: [...OPEN_STATUSES] }, createdAt: { lt: ageCutoff } };
    const oldest = await prisma.moneyOp.findFirst({
      where,
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    });
    if (!oldest) return;
    const marker = await prisma.appSetting.findUnique({ where: { key: STUCK_ALERT_KEY } });
    const lastAt = marker ? Date.parse(marker.value) : NaN;
    if (Number.isFinite(lastAt) && Date.now() - lastAt < STUCK_ALERT_COOLDOWN_MS) return;
    const count = await prisma.moneyOp.count({ where });
    const oldestMin = Math.floor((Date.now() - oldest.createdAt.getTime()) / 60_000);
    await notify(
      `GnomePay: ${count} money op${count === 1 ? "" : "s"} stuck past 15m (oldest ${oldestMin}m). ${APP_BASE}/admin/money`,
    );
    const now = new Date().toISOString();
    await prisma.appSetting.upsert({
      where: { key: STUCK_ALERT_KEY },
      create: { key: STUCK_ALERT_KEY, value: now },
      update: { value: now },
    });
  } catch (err) {
    console.error("[moneyops] stuck alert failed", err);
  }
}
