/**
 * DemocracyCraft Treasury API types.
 * Mirrors the DemocracyCraft Treasury (DCAPI) OpenAPI schemas.
 * Money fields are decimal STRINGS (e.g. "275641.00"), never numbers.
 */

export interface AccountBalanceResponse {
  accountId: number;
  balance: string;
}

export interface AccountByPlayerResponse {
  accountId: number;
  playerUuid: string;
  playerName: string;
}

export interface FirmResponse {
  firmId: number;
  displayName: string;
  discordUrl: string | null;
  hqRegion: string | null;
  archived: boolean;
}

export interface PublicFirmResponse {
  firmId: number;
  displayName: string;
  discordUrl: string | null;
  hqRegion: string | null;
  defaultAccountId: number;
  archived: boolean;
  createdAt: string;
}

export interface FirmBalanceResponse {
  firmId: number;
  displayName: string;
  totalBalance: string;
}

export interface FirmAccountSummaryResponse {
  accountId: number;
  displayName: string;
  accountType: string;
  balance: string;
  archived: boolean;
}

export interface TransactionItem {
  postingId: number;
  txnId: number;
  /** SIGNED decimal string: negative = debit on this account, positive = credit. */
  amount: string;
  memo: string | null;
  message: string | null;
  settledAt: string;
  initiatorUuid: string | null;
  pluginSystem: string | null;
}

export interface TransactionsResponse {
  accountId: number;
  page: number;
  totalPages: number;
  totalItems: number;
  items: TransactionItem[];
}

/** Incremental ledger-sync feed. `since` is exclusive, keyed on txnId, ascending. */
export interface TransactionFeedResponse {
  accountId: number;
  cursor: number;
  nextCursor: number | null; // null when the account has no postings past `since`
  hasMore: boolean;
  items: TransactionItem[];
}

/** Returned by all three transfer endpoints; `txnId` is stable across replays. */
export interface TransferResponse {
  txnId: number;
  fromAccountId: number;
  toAccountId: number;
  amount: string;
  memo: string | null;
  settledAt: string;
}

/** Flat error envelope shared by every endpoint. */
export interface DcapiErrorBody {
  error: string;
  message: string;
}
