import "@/lib/server-guard";
import { env } from "@/lib/env";
import { DcapiError, createRequest, type DcapiResult } from "@gnomecorp/dcapi-client";
import type {
  AccountBalanceResponse,
  AccountByPlayerResponse,
  FirmAccountSummaryResponse,
  FirmBalanceResponse,
  FirmEmployeeResponse,
  FirmResponse,
  FirmRoleResponse,
  FirmTransferRequest,
  PlayerTransferRequest,
  PublicFirmResponse,
  TransactionsResponse,
  TransferRequest,
  TransferResponse,
} from "./types";

/**
 * Typed client for the DemocracyCraft Treasury API, operating as GnomeFundMe via
 * the BUSINESS token. The request machinery (retry/backoff/isTransient + the
 * error envelope) lives in @gnomecorp/dcapi-client; this file binds it to the
 * app's env and defines the firm-scoped method set. Custody stays per-site.
 */

export { DcapiError };
export type { DcapiResult };

const request = createRequest({
  baseUrl: () => env.dcapiBaseUrl(),
  token: () => env.dcapiBusinessToken(),
});

// --- Public API ---

export const dcapi = {
  // Firm (BUSINESS scope)
  getFirm: () => request<FirmResponse>("/api/v1/firms/me"),
  listAccounts: () => request<FirmAccountSummaryResponse[]>("/api/v1/firms/me/accounts"),
  listRoles: () => request<FirmRoleResponse[]>("/api/v1/firms/me/roles"),
  listEmployees: () => request<FirmEmployeeResponse[]>("/api/v1/firms/me/employees"),

  // Public firm info
  getPublicFirm: (firmName: string) =>
    request<PublicFirmResponse>(`/api/v1/firms/${encodeURIComponent(firmName)}`),
  getFirmBalance: (firmName: string) =>
    request<FirmBalanceResponse>(`/api/v1/firms/${encodeURIComponent(firmName)}/balance`),

  // Accounts
  getBalance: (accountId: number) =>
    request<AccountBalanceResponse>(`/api/v1/accounts/${accountId}/balance`),
  getTransactions: (accountId: number, page = 1, limit = 20) =>
    request<TransactionsResponse>(`/api/v1/accounts/${accountId}/transactions`, {
      query: { page, limit },
    }),
  getAccountByPlayer: (params: { uuid?: string; name?: string }) =>
    request<AccountByPlayerResponse>("/api/v1/accounts/by-player", { query: params }),

  // Transfers (idempotent). amount must be a decimal string.
  transferToPlayer: (req: PlayerTransferRequest, idempotencyKey: string) =>
    request<TransferResponse>("/api/v1/transfers/to-player", {
      method: "POST",
      body: req,
      idempotencyKey,
      // Do NOT auto-retry transfers on network error without the same key handling;
      // we pass an idempotency key so a single retry is safe.
      retries: 1,
    }),
  // Account-to-account by raw account id. The only path that targets a SPECIFIC
  // institutional account (e.g. a government department) rather than a player or a
  // firm's default account. Idempotency-key safe; single retry.
  transfer: (req: TransferRequest, idempotencyKey: string) =>
    request<TransferResponse>("/api/v1/transfers", {
      method: "POST",
      body: req,
      idempotencyKey,
      retries: 1,
    }),
  transferToFirm: (req: FirmTransferRequest, idempotencyKey: string) =>
    request<TransferResponse>("/api/v1/transfers/to-firm", {
      method: "POST",
      body: req,
      idempotencyKey,
      retries: 1,
    }),

  /**
   * Existence oracle for a firm by name WITHOUT moving money. Posts a to-firm
   * transfer with amount "0": the Treasury validates the firm FIRST, so a
   * non-existent firm returns FIRM_NOT_FOUND while an existing one returns
   * INVALID_AMOUNT (0 is rejected before any funds move). Resolves any firm
   * globally + case-insensitively. Verified live against the production API
   * (confirmed by live probing of the Treasury API). Throws on
   * network/auth/rate-limit so the caller never reads ambiguity as "not found".
   */
  firmExists: async (firmName: string): Promise<boolean> => {
    try {
      await request<TransferResponse>("/api/v1/transfers/to-firm", {
        method: "POST",
        body: { fromAccountId: env.firmAccountId(), toFirm: firmName, amount: "0" },
        retries: 0,
      });
      // A 0-amount transfer should never settle; if the API ever accepts it,
      // the firm clearly exists (and no money moved on a 0 transfer anyway).
      return true;
    } catch (err) {
      if (err instanceof DcapiError) {
        if (err.code === "INVALID_AMOUNT") return true; // firm resolved, amount rejected
        if (err.code === "FIRM_NOT_FOUND") return false; // firm does not exist
      }
      throw err;
    }
  },
};

export type Dcapi = typeof dcapi;
