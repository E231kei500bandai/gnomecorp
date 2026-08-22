# 🍄 GnomeStack

A **paid-newsletter platform** (Substack style) for DemocracyCraft, operated by **GnomeCorp**.
Writers sign in with Discord, link their Minecraft account, and run a **publication** - posting
free or paid articles. Readers add server money to a GnomeStack-custodied wallet and **subscribe,
buy a pass, or unlock a single post**. GnomeStack is **no-fee**: creators keep 100% of every
paid transaction (`PLATFORM_FEE_RATE` is 0), and adding funds and payouts are free too.

All real money movement goes through the **DemocracyCraft Treasury API** (docs live in the
separate `DCAPI` repo, outside this monorepo). GnomeStack operates as the firm **GnomeStack** (firm 2162, custodial
account 107654) using its BUSINESS token. It is adapted from the GnomeFundMe custodial-money
platform.

> Balances are **in-game server currency only** - not real money.

## Stack

| | |
|---|---|
| Web | Next.js 16 (App Router, RSC) + React 19 + TypeScript |
| Auth | Auth.js v5 - Discord OAuth, database sessions |
| DB | PostgreSQL 18 (prod) via Prisma 7 (`pg` driver adapter) |
| Styling | Tailwind 4 + a clean publishing theme; dark admin "analyst" console |
| Money | `decimal.js` + Postgres `NUMERIC(18,2)` - never floats |
| Worker | Standalone Node poller (`tsx`): deposit ingestion + subscription billing |
| Tests | Vitest (money / access / billing math) |

## How it works

- **Linking** - the user pays a unique micro-amount to GnomeStack in-game. The poller spots the
  incoming Treasury posting, reads its `initiatorUuid` (the real payer), and links the account.
  The payment is credited as their first wallet deposit.
- **Wallet** - once linked, any incoming transfer from that UUID is auto-credited; users can
  withdraw unspent funds back to Minecraft, or send to another player (free).
- **Monetization (creator's choice)** - a publication can be free, or enable any of: recurring
  **subscription tiers** (monthly/annual), prepaid **passes** (a fixed access window), and
  per-post **unlocks**. A paid post is readable by anyone holding a valid entitlement.
- **Purchases** - every paid action is an **internal ledger move** (no Treasury call):
  `reader wallet → PUBLICATION escrow` in full (fee rate is 0). No network ambiguity on the buy path.
- **Recurring billing** - because the Treasury can't auto-charge, the worker renews subscriptions
  from the subscriber's prepaid wallet on a cadence (`src/lib/billing.ts`); it lapses to
  past-due, then expires, if the wallet runs dry.
- **Payouts** - a creator withdraws their publication's escrow to a Minecraft account via the
  Treasury API with a stable `Idempotency-Key` (reserve → send → reconcile).
- **Ledger** - a double-entry ledger (`USER`/`PUBLICATION`/`FEE`/`OPERATING`/`EXTERNAL`/
  `UNATTRIBUTED`) is the source of truth. A reconciliation check asserts
  `realFirmBalance == Σ(USER+PUBLICATION+FEE+OPERATING+UNATTRIBUTED) + in-flight outflows`.

## Prerequisites

- Node 22+, PostgreSQL 17 (local DB `gnomestack`, user `postgres`).
- A **Discord application** (required to log in):
  1. https://discord.com/developers/applications → New Application ("GnomeStack").
  2. OAuth2 → add redirect `http://localhost:3000/api/auth/callback/discord` (and the prod one,
     `https://gnomestack.com/api/auth/callback/discord`).
  3. Copy the **Client ID** and **Client Secret** into `.env` (`AUTH_DISCORD_ID` /
     `AUTH_DISCORD_SECRET`).

`.env` is gitignored and already holds the local `DATABASE_URL`, a generated `AUTH_SECRET`, and
the GnomeStack `DCAPI_BUSINESS_TOKEN`. See `.env.example`.

## Setup & run

```bash
npm install
npm run db:migrate        # apply Prisma migrations
npm run dev               # web app -> http://localhost:3000
npm run worker            # ingestion + billing worker (second terminal)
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
npm run test              # vitest (money + access + billing math)
npm run build             # production build
npm run worker -- once    # single ingestion + billing cycle (good for testing)
npx tsx scripts/smoke-billing.ts   # real-DB billing lifecycle smoke
npm run db:studio         # Prisma Studio
```

## Verifying end-to-end (uses real production money - keep amounts tiny)

1. Sign in with Discord → **Link MC** → pay the unique amount to GnomeStack in-game. With the
   worker running, you're linked and the deposit is credited automatically.
2. **Start a publication**, enable a subscription tier (and/or a pass, and/or per-post pricing),
   and **publish a paid post**.
3. From a second account, **subscribe / buy a pass / unlock the post**, and confirm the paywall
   opens and the publication escrow credits in full.
4. As the creator, **withdraw** the publication's escrow; confirm it arrives in-game and the
   payout shows `SENT`.
5. Open **/admin** → reconciliation should read `balanced` (drift 0.00).

## Project layout

```
src/
  app/
    (site)/                # reader + creator: home, discover, p/[pub], p/[pub]/[post], inbox,
                           #   start, dashboard, dashboard/[pub], wallet, link, settings, leaderboard
    admin/                 # dark analyst console: overview, publications, treasury, deposits,
                           #   withdrawals, ledger, players, audit
  lib/
    dcapi/                 # typed Treasury API client
    db.ts money.ts env.ts  # Prisma client, decimal helpers, typed env
    ledger.ts              # double-entry postings with row-locked balances
    fees.ts                # fee math (PLATFORM_FEE_RATE = 0: no platform fee)
    access.ts              # the unified entitlement / paywall engine
    purchases.ts           # shared charge helper + interval math
    billing.ts             # recurring-subscription renewal worker
    publications.ts posts.ts subscriptions.ts   # read helpers / view models
    publication-payouts.ts # creator payout: reserve -> send -> reconcile
    withdrawals.ts firm-withdrawals.ts reconcile.ts verification.ts markdown.ts
    actions/               # server actions: purchase, publications, posts, subscriptions, wallet, admin, ...
  server/ingest.ts         # deposit-ingestion + classification
  worker/poller.ts         # standalone poller + billing entrypoint
prisma/schema.prisma       # data model
```

## Deploy

Railway services `gnomestack-web` + `gnomestack-worker` + `Postgres`. Both app services
deploy via CLI upload only (no GitHub connection):

```bash
railway up --ci --service gnomestack-web
railway up --ci --service gnomestack-worker
```

Money-code changes must ship to BOTH services (web and worker together). The acceptance
gate is a reconcile drift of zero, checked before and after every money change.
Domain: **gnomestack.com**.

## Status

Live in production at **gnomestack.com** (web + worker on Railway). Built and verified:
scaffold, ledger + money core (unit-tested), MC linking, deposit ingestion, wallet, the
unified entitlement/paywall engine, subscriptions + passes + per-post unlocks (no fee),
worker-driven recurring billing (real-DB lifecycle smoke: subscribe→renew→past-due→expire,
escrow == Σ net, drift 0.00), creator payouts, publications + posts + comments, full admin
console.
