# GnomeCorp - community handoff

This is an archived source snapshot of the GnomeCorp estate, released to the community under the MIT License (see `LICENSE`). The original hosted services have been shut down. Nobody is maintaining this; fork, run, and change it freely.

## What this is

An npm-workspaces monorepo of four apps that ran on the DemocracyCraft Minecraft server economy:

- `apps/stack` - GnomeStack, a paid-publications platform (Substack-style).
- `apps/fundme` - GnomeFundMe, a crowdfunding platform.
- `apps/pay` - GnomePay + GnomeBeacon, cross-site identity/wallet orchestration and a self-serve ad platform.
- `apps/radio` - GnomeRadio, a community-music station. Built but never deployed.

Shared packages live in `packages/` (`money`, `dcapi-client`, `payments-core`, `bucket`, `audio`), each with its own README. GnomeStats (the market-analytics site) is a separate repository, archived alongside this one.

## What is NOT included

- No secrets, tokens, API keys, `.env` files, or databases. You provide your own.
- No user data, ledgers, or content from the original sites.
- The original operator's private and operator-specific material was removed from this snapshot: legal and compliance files, the operator's in-game legislative work, internal planning and design docs, and the deploy/ops scripts that hardcoded the operator's own machine and infrastructure. What remains is the application source and its per-app README plus this file.

## Hard dependency: DemocracyCraft

These are not standalone apps. Every money app talks to the DemocracyCraft Treasury API. To run one you must, on DemocracyCraft, register your own in-game firm, issue your own BUSINESS Treasury token, and hold your own custodial account. You also need your own Discord OAuth application, your own Postgres, and your own DNS. The original firms, accounts, and tokens are not transferable and have been revoked. GnomeStats reads ChestShop market data and needs its own BUSINESS token even though it moves no money.

## Standing one up

1. `npm install` at the repo root.
2. Each app has a `.env.example` documenting the variables it reads. Copy it to `.env` and fill in your own values.
3. Generate the Prisma client and run migrations with the app's `package.json` scripts (`generate`, `migrate`).
4. Register your Discord OAuth redirect for `http://localhost:3000` for local dev. All apps bind that port, so run one at a time.
5. Each app deploys as a web service plus a worker service plus a Postgres database. `railway.web.json` / `railway.worker.json` show the original service shape, but any Node host works.

## License and attribution

MIT (`LICENSE`). Bundled Twemoji emoji art is CC-BY 4.0; keep the attribution as described in `NOTICE`.

No warranty. Not affiliated with or endorsed by DemocracyCraft.
