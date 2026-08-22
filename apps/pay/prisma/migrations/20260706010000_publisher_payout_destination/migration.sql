-- A firm payout destination an owner has requested but that an admin has not yet
-- verified + approved. NULL means the active destination (payoutKind/payoutAccountId)
-- is authoritative. Additive.
ALTER TABLE "Publisher" ADD COLUMN "pendingPayoutFirm" TEXT;
