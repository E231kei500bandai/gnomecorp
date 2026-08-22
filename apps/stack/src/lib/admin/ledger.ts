import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { LedgerAccountType, LedgerTxnType } from "@/generated/prisma/enums";

export const LEDGER_TXN_TYPES = Object.values(LedgerTxnType) as string[];
export const LEDGER_ACCOUNT_TYPES = Object.values(LedgerAccountType) as string[];

const LEDGER_PAGE_SIZE = 60;

function accountLabel(a: { key: string | null; userId: string | null; user?: { name: string | null; minecraftLink: { playerName: string } | null } | null }): string {
  return a.key ?? a.user?.minecraftLink?.playerName ?? a.user?.name ?? (a.userId ? a.userId.slice(0, 8) : "?");
}

export interface LedgerRow {
  id: string;
  txnId: string;
  time: string;
  type: string;
  memo: string;
  account: string;
  accountType: string;
  amount: string;
  balanceAfter: string;
}

export async function getLedgerPage(opts: { type?: string; account?: string; sign?: string; q?: string; page?: number }): Promise<{
  rows: LedgerRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const and: Prisma.LedgerPostingWhereInput[] = [];
  if (opts.type && LEDGER_TXN_TYPES.includes(opts.type)) and.push({ txn: { type: opts.type as LedgerTxnType } });
  if (opts.account && LEDGER_ACCOUNT_TYPES.includes(opts.account)) and.push({ account: { type: opts.account as LedgerAccountType } });
  if (opts.sign === "pos") and.push({ amount: { gt: 0 } });
  else if (opts.sign === "neg") and.push({ amount: { lt: 0 } });
  if (opts.q?.trim()) and.push({ txn: { memo: { contains: opts.q.trim(), mode: "insensitive" } } });
  const where: Prisma.LedgerPostingWhereInput = and.length ? { AND: and } : {};

  const [rows, total] = await Promise.all([
    prisma.ledgerPosting.findMany({
      where,
      include: { txn: true, account: { include: { user: { include: { minecraftLink: true } } } } },
      orderBy: { txn: { createdAt: "desc" } },
      skip: (page - 1) * LEDGER_PAGE_SIZE,
      take: LEDGER_PAGE_SIZE,
    }),
    prisma.ledgerPosting.count({ where }),
  ]);

  return {
    page,
    pageSize: LEDGER_PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / LEDGER_PAGE_SIZE)),
    rows: rows.map((p) => ({
      id: p.id,
      txnId: p.txnId,
      time: p.txn.createdAt.toISOString(),
      type: p.txn.type,
      memo: p.txn.memo ?? "",
      account: accountLabel(p.account),
      accountType: p.account.type,
      amount: p.amount.toString(),
      balanceAfter: p.balanceAfter.toString(),
    })),
  };
}

export async function getTxnDetail(txnId: string) {
  const txn = await prisma.ledgerTxn.findUnique({
    where: { id: txnId },
    include: { postings: { include: { account: { include: { user: { include: { minecraftLink: true } } } } } } },
  });
  if (!txn) return null;
  return {
    id: txn.id,
    type: txn.type,
    memo: txn.memo ?? "",
    createdAt: txn.createdAt.toISOString(),
    metadata: txn.metadata ? JSON.stringify(txn.metadata) : null,
    postings: txn.postings.map((p) => ({
      account: accountLabel(p.account),
      type: p.account.type,
      amount: p.amount.toString(),
      balanceAfter: p.balanceAfter.toString(),
    })),
  };
}
