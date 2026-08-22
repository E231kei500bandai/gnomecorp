import "@/lib/server-guard";
import { env } from "@/lib/env";
import { DcapiError, createRequest, type DcapiResult } from "@gnomecorp/dcapi-client";
import type {
  AccountBalanceResponse,
  AccountByPlayerResponse,
  FirmAccountSummaryResponse,
  FirmBalanceResponse,
  FirmResponse,
  PublicFirmResponse,
  TransactionFeedResponse,
  TransactionsResponse,
  TransferResponse,
} from "./types";

/**
 * Typed client for the DemocracyCraft Treasury API, operating as GnomePay
 * (firm 2231) via the BUSINESS token. The request machinery (retry/backoff/
 * isTransient + the error envelope) lives in @gnomecorp/dcapi-client; this file
 * binds it to the app's env and defines GnomePay's method set. An optional
 * per-call token lets a caller operate as a different firm (e.g. GnomeBeacon for
 * ad money) - see RequestOptions.token in the shared client.
 */

export { DcapiError };
export type { DcapiResult };

const request = createRequest({
  baseUrl: () => env.dcapiBaseUrl(),
  token: () => env.dcapiBusinessToken(),
});

// --- Public API ---

export const dcapi = {
  // Firm (BUSINESS scope) - GnomePay's own firm.
  getFirm: () => request<FirmResponse>("/api/v1/firms/me"),
  listAccounts: () => request<FirmAccountSummaryResponse[]>("/api/v1/firms/me/accounts"),

  // Firm-by-name (owner-scoped) - resolves firms GnomePay owns/belongs to.
  getPublicFirm: (firmName: string) =>
    request<PublicFirmResponse>(`/api/v1/firms/${encodeURIComponent(firmName)}`),
  getFirmBalance: (firmName: string) =>
    request<FirmBalanceResponse>(`/api/v1/firms/${encodeURIComponent(firmName)}/balance`),

  // Accounts - balances are PUBLIC; by-player resolves any player (name<->uuid<->account).
  getBalance: (accountId: number) =>
    request<AccountBalanceResponse>(`/api/v1/accounts/${accountId}/balance`),
  getAccountByPlayer: (params: { uuid?: string; name?: string }) =>
    request<AccountByPlayerResponse>("/api/v1/accounts/by-player", { query: params }),

  // Paged transaction history, newest-first, for reconciling whether a specific
  // transfer settled. A firm-account's history requires that firm's own token, so
  // the GnomeBeacon reconcile passes env.adsDcapiToken().
  getTransactions: (accountId: number, page = 1, limit = 20, token?: string) =>
    request<TransactionsResponse>(`/api/v1/accounts/${accountId}/transactions`, {
      query: { page, limit },
      token,
    }),

  // Incremental ledger feed - `since` is exclusive, keyed on txnId, ascending.
  // A firm-account feed requires that firm's own token, so callers pass it.
  getAccountFeed: (accountId: number, since: number, limit?: number, token?: string) =>
    request<TransactionFeedResponse>(`/api/v1/accounts/${accountId}/transactions/feed`, {
      query: { since, limit },
      token,
    }),

  // --- Money movement (BUSINESS scope). ALWAYS pass an Idempotency-Key so a
  // retried transfer is deduped by the server rather than double-sent. `amount`
  // is a decimal STRING. ---

  transferToAccount: (args: {
    fromAccountId: number;
    toAccountId: number;
    amount: string;
    memo: string;
    idempotencyKey: string;
    token?: string;
  }) =>
    request<TransferResponse>("/api/v1/transfers", {
      method: "POST",
      idempotencyKey: args.idempotencyKey,
      token: args.token,
      body: {
        fromAccountId: args.fromAccountId,
        toAccountId: args.toAccountId,
        amount: args.amount,
        memo: args.memo,
      },
    }),

  transferToPlayer: (args: {
    fromAccountId: number;
    toPlayerUuid: string;
    amount: string;
    memo: string;
    idempotencyKey: string;
    token?: string;
  }) =>
    request<TransferResponse>("/api/v1/transfers/to-player", {
      method: "POST",
      idempotencyKey: args.idempotencyKey,
      token: args.token,
      body: {
        fromAccountId: args.fromAccountId,
        toPlayerUuid: args.toPlayerUuid,
        amount: args.amount,
        memo: args.memo,
      },
    }),
};

export type Dcapi = typeof dcapi;
