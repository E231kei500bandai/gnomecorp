# gnomecorp

npm-workspaces monorepo for the GnomeCorp estate.

```
apps/
  stack/    GnomeStack   (own prisma schema + @/generated/prisma, own Railway web+worker)
  fundme/   GnomeFundMe  (own prisma schema + @/generated/prisma, own Railway web+worker)
  pay/      GnomePay     (non-custodial orchestrator; no ledger)
packages/
  money/          @gnomecorp/money         pure decimal helpers (zero Prisma)
  dcapi-client/   @gnomecorp/dcapi-client  DemocracyCraft Treasury HTTP client (zero Prisma)
  payments-core/  @gnomecorp/payments-core ledger + reserve-then-send outbox + reconcile invariant
```

## Design invariants

- **Custody stays per-site.** Each app owns its treasury token, firm account, and ledger DB. The
  shared engine is injected with them; it never centralizes money.
- **The shared package never imports `@/generated/prisma`.** App Prisma clients + enum *values* are
  injected (structural typing), because the money-table enums diverge across apps
  (`PUBLICATION` on stack vs `CAMPAIGN` on fundme).
- **Incremental migration only.** `reconcile drift == 0.00` is the acceptance gate at every phase.

Shared packages are raw TypeScript consumed via `workspace` deps + Next `transpilePackages`
(no build step). Each app keeps its own `@/*` -> `./src/*` alias.
