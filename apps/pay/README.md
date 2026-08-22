# GnomePay

Live estate orchestrator at **gnomepay.org**: unified identity + payments coordination
for the GnomeCorp sites (GnomeFundMe, GnomeStack), plus the GnomeAds/GnomeBeacon
self-serve ad platform. Non-custodial for site money and has no ledger of its own.

- **Firm:** GnomePay (firm 2231), coordinator custodial account 108394.
- **Stack:** Next.js 16 (App Router) + React 19 + TypeScript, Auth.js v5 (Discord,
  DB sessions), Prisma 7 + PostgreSQL, Tailwind 4.
- **Boundary:** GnomePay never shares a database with the sites and never writes
  their data directly. It integrates only via each site's service-authed internal
  ops API. It holds identity + orchestration state, not custody of site wallets.

Design docs: `docs/gnomepay-uplift-plan.md` (estate money topology, orchestrator
model) and `docs/gnomeads.md` (ad platform).

## What runs in production

- **Cross-site identity.** One Discord login across the estate, plus first-party
  Minecraft linking: the user pays an exact unique micro-amount to the GnomeBeacon
  account in-game, the deposit ingest matches it to their open challenge and
  finalizes the canonical Identity link (the deposit becomes their ad credit).
- **Unified wallet.** Shows each site's balance via the service APIs and orchestrates
  withdrawals and cross-site transfers between GnomeStack and GnomeFundMe balances.
  GnomePay freezes an idempotency key, records a MoneyOp, and calls the site's
  `/api/gnomepay/moneyop` endpoint; the site runs its own reserve-then-send with its
  own treasury token, so a retried op can never double-send.
- **GnomeAds (GnomeBeacon).** Self-serve advertising: advertiser deposits and
  campaign builder, auctioned serving on the publisher sites, publisher payouts and
  withdrawals. Ad money is isolated in the GnomeBeacon firm (firm 3605, account
  121927) and never touches the GnomePay coordinator account (108394); the worker
  refuses to start if that isolation is misconfigured.
- **Worker** (separate Railway service): deposit ingest, ad spend flush, campaign
  transitions, fraud monitor, publisher payouts, withdrawals, link-challenge expiry,
  and the money-op + ads reconcile passes.

## Setup

```bash
npm install
cp .env.example .env   # fill in DATABASE_URL, AUTH_*, DCAPI_BUSINESS_TOKEN, ADS_*
npx prisma generate
npm run db:migrate     # needs a local Postgres "gnomepay" database
npm run dev
npm run worker         # second terminal: ingest + ad jobs + reconcile
```

`npm run ads:seed` seeds the first-party publishers; a publisher stays PENDING (will
not serve) until its `*_PAYOUT_ACCOUNT_ID` is set in `.env`.

## Deploy

Railway services `gnomepay-web` + `gnomepay-worker` + `Postgres`, CLI upload only
(no GitHub connection): `railway up --ci --service gnomepay-web` and again for
`gnomepay-worker`. Money-code changes must ship to BOTH (web and worker together).
