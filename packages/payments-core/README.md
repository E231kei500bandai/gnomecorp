# @gnomecorp/payments-core

Shared money engine for the GnomeCorp estate: an injected double-entry ledger posting engine, a reserve-then-send outbox state machine, the reconcile invariant, and the cross-site estate-credit helper. Consumed as raw TS (no build step) by GnomeStack, GnomeFundMe, and GnomePay's ads wallet via workspace deps; all three apps list it in Next `transpilePackages`.

Custody stays per-site. Each app owns its treasury token, firm account, and ledger DB and injects them into this engine. The package centralizes the algorithms, never the money.

## Injection contract

This package NEVER imports any app's `@/generated/prisma`. The money-table enums diverge between sites (`LedgerAccountType.PUBLICATION` on stack, `CAMPAIGN` on fundme), so nothing here can name a concrete Prisma type or enum. Instead:

- `createLedgerEngine<TX, TType, TMeta>` (src/ledger.ts) takes a structural `LedgerAdapter` the app implements against its own Prisma client. `TX`/`TType`/`TMeta` are the app's transaction-client, `LedgerTxnType`, and metadata types, threaded through as generics, so each adapter is fully type-checked against its own client (each app binds it in its `src/lib/ledger.ts`) while the divergent enums never reach this package. Account types cross the boundary as their string wire values.
- `createOutboxSender` (src/outbox.ts) takes an `OutboxSpec` with the app's `WithdrawalStatus` values (`SENT`/`FAILED`/`NEEDS_RECONCILE`) injected as strings, plus app-supplied load/send/scan/refund/notify bindings.

## Ledger engine (src/ledger.ts)

Owns the posting algorithm: every txn has at least 2 postings summing to exactly zero, involved account rows are locked FOR UPDATE in deterministic (sorted) order, cached balances are updated in the same tx as the postings, and only `negativeAllowed` account types (in practice just EXTERNAL) may go negative. `InsufficientFundsError` fires when a posting would take any other account below zero. That non-negative guard is what makes a reserve a real hold.

## Outbox state machine (src/outbox.ts)

Every estate money-out path (wallet withdrawal, campaign/publication payout, firm withdrawal, firm payout) is reserve-then-send:

1. The app reserves atomically in one DB transaction: a USER (or pool) -> EXTERNAL ledger posting, whose non-negative guard IS the hold, plus a record row with a frozen Idempotency-Key and status PENDING. This part is model-specific and stays app-side.
2. `createOutboxSender(spec).send(id)` drives the rest:
   - Terminal states (SENT/FAILED) are never re-driven.
   - Payments paused: the Treasury is never called; the op stays reserved.
   - Success: terminal-safe `markSent`, then the `onSent` hook.
   - Transient Treasury failure (network/429/5xx) is AMBIGUOUS: keep the reserve and retry with the same Idempotency-Key. Past `graceMs` (8 minutes in every app), stop guessing and resolve against the firm's Treasury ledger: settled -> SENT, confirmed absent -> refund, ledger unreadable -> stay reserved (never refund on an unconfirmed absence).
   - Deterministic rejection: refund immediately.

Status writes are terminal-safe: `markSent`/`markNeedsReconcile` are guarded (app-side `updateMany` on non-terminal status) and report whether they applied, so a slow or stale sender can never resurrect an already-resolved op. `refund` is row-locked and terminal-safe app-side, so a terminal row can never be double-refunded. Both guards exist because their absence caused a real double-refund incident.

## Reconcile invariant (src/reconcile.ts)

One definition of the invariant for the whole estate:

```
realFirmBalance == sum(claim account types) + inFlight
```

- Claim types are USER, FEE, OPERATING, UNATTRIBUTED plus the site's escrow type (PUBLICATION on stack, CAMPAIGN on fundme).
- EXTERNAL is excluded: it is the mirror account and nets to -realFirmBalance.
- `inFlight` is the sum of reserved-but-not-yet-settled outflows (status PENDING or NEEDS_RECONCILE) across the site's outflow models.
- `buildReconcileReport` is pure; the app fetches the raw figures. `ok` means |drift| <= 0.001.

`drift == 0.00` is the acceptance gate for any money change: run each site's check BEFORE and AFTER.

```
npm run reconcile:check -w gnomestack
npm run reconcile:check -w gnomefundme
```

Both exit 0 when balanced and 1 on drift.

## Estate settlement (src/estate.ts + app-side tagging)

Cross-site transfers settle firm-to-firm. The settlement leg is a firm payout whose Idempotency-Key ends in `-out` (GnomePay's orchestrator sets `<opKey>-out`; a random UUID can never end that way), and the sender tags its Treasury memo `[estate-settlement]` (the tag and key logic live app-side in the sites' firm-payouts.ts; this package's `src/estate.ts` provides only the destination credit). The destination's deposit-ingest recognises the tag, classifies the inflow ESTATE_SETTLEMENT_IN, and posts NO ledger movement. `creditUserBalance` is the sole credit on the destination: it dedupes on the GnomePay idempotency key (including the unique-violation race) so a retried leg never double-credits.
