-- Ambiguous-send state for the shared @gnomecorp/payments-core outbox engine: a
-- transient Treasury failure past the grace window is resolved against the ledger
-- (settled -> SENT, confirmed-absent -> refund) rather than blindly re-sent or refunded.
ALTER TYPE "PayoutStatus" ADD VALUE 'NEEDS_RECONCILE';
