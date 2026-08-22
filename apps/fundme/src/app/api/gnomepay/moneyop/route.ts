import { NextResponse } from "next/server";
import { checkGnomePayService } from "@/lib/gnomepay-service";
import { requestWithdrawal, WithdrawalError } from "@/lib/withdrawals";
import { requestFirmPayout, FirmPayoutError } from "@/lib/firm-payouts";
import { creditUserBalance } from "@/lib/money-credit";
import { InsufficientFundsError } from "@gnomecorp/payments-core";

export const dynamic = "force-dynamic";

/**
 * Money op initiated by the GnomePay coordinator on behalf of one of this site's
 * users. Service-authed + behind GNOMEPAY_EXPORT_ENABLED (inert until enabled).
 * GnomePay owns identity + the idempotency key; this site does the actual
 * reserve-then-send with its own treasury token. Kinds:
 *   withdraw          - to the user's own linked account
 *   transfer_player   - to another player's uuid (requires ack)
 *   transfer_firm     - to a firm by name (requires ack, firm-exists checked)
 *
 *   POST /api/gnomepay/moneyop
 *   { siteUserId, kind, amount, toUuid?, toFirm?, ackIrreversible?, idempotencyKey }
 *   -> { status, amount, error? } | { error, message }
 */
export async function POST(req: Request) {
  // Own flag (separate from the read-only export) so this real-money endpoint stays
  // fully inert until it is deliberately turned on.
  if ((process.env.GNOMEPAY_MONEYOPS_ENABLED ?? "").trim().toLowerCase() !== "true") {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }
  const gate = checkGnomePayService(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const siteUserId = body?.siteUserId;
  const kind = body?.kind;
  const amount = body?.amount;
  const idempotencyKey = body?.idempotencyKey;
  const ack = body?.ackIrreversible === true;
  if (typeof siteUserId !== "string" || typeof amount !== "string" || typeof idempotencyKey !== "string") {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }

  try {
    if (kind === "withdraw") {
      const r = await requestWithdrawal(siteUserId, amount, { idempotencyKey, skipCooldown: true });
      return NextResponse.json({ status: r.status, amount: r.amount, error: r.error });
    }
    if (kind === "transfer_player") {
      if (typeof body?.toUuid !== "string") return NextResponse.json({ error: "NO_RECIPIENT" }, { status: 400 });
      if (!ack) return NextResponse.json({ error: "NOT_ACKNOWLEDGED" }, { status: 400 });
      const r = await requestWithdrawal(siteUserId, amount, { idempotencyKey, skipCooldown: true, toUuid: body.toUuid });
      return NextResponse.json({ status: r.status, amount: r.amount, error: r.error });
    }
    if (kind === "transfer_firm") {
      if (typeof body?.toFirm !== "string") return NextResponse.json({ error: "NO_FIRM" }, { status: 400 });
      const r = await requestFirmPayout(siteUserId, body.toFirm, amount, ack, { idempotencyKey, skipCooldown: true });
      return NextResponse.json({ status: r.status, amount: r.amount, error: r.error });
    }
    if (kind === "transfer_in") {
      // Destination leg of a cross-site transfer: the money already landed in this
      // firm's account; credit the user. Idempotent on the key.
      const ref = typeof body?.ref === "string" ? body.ref : idempotencyKey;
      const r = await creditUserBalance(siteUserId, amount, idempotencyKey, ref);
      return NextResponse.json({ status: r.status, amount: r.amount });
    }
    return NextResponse.json({ error: "BAD_KIND" }, { status: 400 });
  } catch (e) {
    if (e instanceof WithdrawalError || e instanceof FirmPayoutError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: 422 });
    }
    // Deterministic ledger refusal: the balance is short. Terminal for this key
    // (a 500 here would make the coordinator retry a hopeless op forever).
    if (e instanceof InsufficientFundsError) {
      return NextResponse.json({ error: "INSUFFICIENT_FUNDS", message: "Insufficient funds." }, { status: 422 });
    }
    // Unexpected failure: return 500 so the coordinator retries instead of marking the op FAILED.
    console.error("[gnomepay moneyop] unexpected error", e);
    return NextResponse.json({ error: "INTERNAL_ERROR", message: "internal error" }, { status: 500 });
  }
}
