# 🍄 GnomeFundMe

A **crowdfunding platform** (GoFundMe / Kickstarter / Patreon style) for DemocracyCraft,
operated by **GnomeCorp**. Players sign in with Discord, link their Minecraft account, add
server money to a GnomeFundMe-custodied wallet, and **back or raise campaigns**. GnomeFundMe
is **no-fee**: contributions, adding funds, and payouts are all free (the ledger `FEE`
account exists but is inert).

All real money movement goes through the **DemocracyCraft Treasury API** (docs live in the
separate `DCAPI` repo, outside this monorepo). GnomeFundMe operates as the firm **GnomeFundMe** (firm 2099,
custodial account 107024) using its BUSINESS token. It is adapted from the GnomeStakes
custodial-money platform.

> Balances are **in-game server currency only** - not real money.

## Stack

| | |
|---|---|
| Web | Next.js 16 (App Router, RSC) + React 19 + TypeScript |
| Auth | Auth.js v5 - Discord OAuth, database sessions |
| DB | PostgreSQL 18 (prod) via Prisma 7 (`pg` driver adapter) |
| Styling | Tailwind 4 + a warm custom GnomeFundMe theme; dark admin "analyst" console |
| Money | `decimal.js` + Postgres `NUMERIC(18,2)` - never floats |
| Ingestion | Standalone Node poller (`tsx`) with a Postgres advisory lock |
| Tests | Vitest (money math / zero-sum) |

## How it works

- **Linking** - the user pays a unique micro-amount to GnomeFundMe in-game. The poller
  spots the incoming Treasury posting, reads its `initiatorUuid` (the real payer), and
  links the account. The payment is credited as their first wallet deposit.
- **Wallet** - once linked, any incoming transfer from that UUID is auto-credited; users
  can withdraw unspent funds back to Minecraft, or send to another player (free).
- **Contributions** - backing a campaign is an **internal ledger move** (no Treasury call):
  `USER wallet → CAMPAIGN escrow` in full - no fee is taken, so the campaign keeps 100% of
  the gift.
- **Payouts** - a creator withdraws their campaign's escrow to a Minecraft account via the
  Treasury API with a stable `Idempotency-Key` (reserve → send → reconcile).
- **Ledger** - a double-entry ledger (`USER`/`CAMPAIGN`/`FEE`/`OPERATING`/`EXTERNAL`/
  `UNATTRIBUTED`) is the source of truth. A reconciliation check asserts
  `realFirmBalance == Σ(USER+CAMPAIGN+FEE+OPERATING+UNATTRIBUTED) + in-flight outflows`.

## Prerequisites

- Node 22+, PostgreSQL 17 (local DB `gnomefundme`, user `postgres`).
- A **Discord application** (required to log in):
  1. https://discord.com/developers/applications → New Application ("GnomeFundMe").
  2. OAuth2 → add redirect `http://localhost:3000/api/auth/callback/discord` (and the prod
     one, `https://gnomefundme.org/api/auth/callback/discord`).
  3. Copy the **Client ID** and **Client Secret** into `.env` (`AUTH_DISCORD_ID` /
     `AUTH_DISCORD_SECRET`).

`.env` is gitignored and already holds the local `DATABASE_URL`, a generated `AUTH_SECRET`,
and the GnomeFundMe `DCAPI_BUSINESS_TOKEN`. See `.env.example`.

## Setup & run

```bash
npm install
npm run db:migrate        # apply Prisma migrations
npm run dev               # web app -> http://localhost:3000
npm run worker            # deposit-ingestion poller (second terminal)
```

The first worker run **bootstraps** the cursor past existing Treasury history and seeds
`OPERATING` with the firm's current custodial balance - so reconciliation holds from t=0.

Make yourself an admin (or set `ADMIN_MC_UUIDS` to auto-grant on link):

```bash
npm run make-admin -- you@example.com      # or your Discord ID / username
```

## Useful commands

```bash
npm run typecheck         # tsc --noEmit
npm run test              # vitest (money math)
npm run build             # production build
npm run worker -- once    # single ingestion cycle (good for testing)
npm run db:studio         # Prisma Studio
```

## Verifying end-to-end (uses real production money - keep amounts tiny)

1. Sign in with Discord → **Link MC** → pay the unique amount to GnomeFundMe in-game. With
   the worker running, you're linked and the deposit is credited automatically.
2. **Start a campaign**, then **contribute** to it and confirm the campaign escrow credits
   in full.
3. As the creator, **withdraw** the campaign's escrow; confirm it arrives in-game and the
   payout shows `SENT`.
4. Open **/admin** → reconciliation should read `balanced` (drift 0.00).

## Project layout

```
src/
  app/
    (site)/                # player routes: home, discover, c/[slug], start, dashboard, wallet, link
    admin/                 # dark analyst console: overview, campaigns, treasury, deposits, payouts, ledger, users, audit
  lib/
    dcapi/                 # typed Treasury API client
    db.ts money.ts env.ts  # Prisma client, decimal helpers, typed env
    ledger.ts              # double-entry postings with row-locked balances
    campaigns.ts           # campaign read helpers / view models
    campaign-payouts.ts    # creator payout: reserve -> send -> reconcile
    withdrawals.ts firm-withdrawals.ts reconcile.ts verification.ts
    actions/               # server actions: contribute, campaigns, wallet, admin, ...
  server/ingest.ts         # deposit-ingestion + classification
  worker/poller.ts         # standalone poller entrypoint
prisma/schema.prisma       # data model
```

## Deploy

Railway services `gnomefundme-web` + `gnomefundme-worker` + `Postgres`. Both app services
are GitHub-connected to `Baivo/gnomecorp` branch `main`: a push to main auto-deploys web
AND worker. `railway up --ci --service <svc>` also works for hotfixes, but the next push
to main redeploys from git and drops anything not committed. Deploy web and worker together. The acceptance gate is a reconcile drift of zero,
checked before and after every money change. Domain: **gnomefundme.org**.

## Status

Live in production at **gnomefundme.org** (web + worker on Railway). Built and verified:
scaffold, Discord auth, ledger + money core (unit-tested), MC linking, deposit ingestion
(reconcile drift 0.00), wallet deposit/withdraw, campaigns + contributions (no fee),
creator payouts, full admin console.
