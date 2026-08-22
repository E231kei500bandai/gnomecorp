import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { WithdrawalStatus } from "@/generated/prisma/enums";

export const WITHDRAWAL_STATUSES = Object.values(WithdrawalStatus) as string[];

export interface WithdrawalRow {
  id: string;
  kind: "player" | "payout" | "firm";
  createdAt: string;
  amount: string;
  status: string;
  target: string;
  targetUuid: string;
  publication: string | null;
  dcapiTxnId: string | null;
  error: string | null;
}

export async function getWithdrawalsPage(opts: { status?: string; kind?: string; page?: number }): Promise<{
  rows: WithdrawalRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}> {
  const page = Math.max(1, opts.page ?? 1);
  const statusFilter = opts.status && WITHDRAWAL_STATUSES.includes(opts.status) ? { status: opts.status as WithdrawalStatus } : {};
  const wantPlayer = !opts.kind || opts.kind === "player";
  const wantPayout = !opts.kind || opts.kind === "payout";
  const wantFirm = !opts.kind || opts.kind === "firm";

  const [players, payouts, firms] = await Promise.all([
    wantPlayer
      ? prisma.withdrawal.findMany({ where: statusFilter, orderBy: { createdAt: "desc" }, take: 1000, include: { user: { include: { minecraftLink: true } } } })
      : Promise.resolve([]),
    wantPayout
      ? prisma.publicationPayout.findMany({ where: statusFilter, orderBy: { createdAt: "desc" }, take: 1000, include: { publication: { select: { title: true } } } })
      : Promise.resolve([]),
    wantFirm ? prisma.firmWithdrawal.findMany({ where: statusFilter, orderBy: { createdAt: "desc" }, take: 1000 }) : Promise.resolve([]),
  ]);

  const merged: WithdrawalRow[] = [
    ...players.map((w) => ({
      id: w.id,
      kind: "player" as const,
      createdAt: w.createdAt.toISOString(),
      amount: w.amount.toString(),
      status: w.status,
      target: w.user.minecraftLink?.playerName ?? w.toUuid,
      targetUuid: w.toUuid,
      publication: null,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      error: w.error,
    })),
    ...payouts.map((w) => ({
      id: w.id,
      kind: "payout" as const,
      createdAt: w.createdAt.toISOString(),
      amount: w.amount.toString(),
      status: w.status,
      target: w.toName ?? w.toUuid,
      targetUuid: w.toUuid,
      publication: w.publication.title,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      error: w.error,
    })),
    ...firms.map((w) => ({
      id: w.id,
      kind: "firm" as const,
      createdAt: w.createdAt.toISOString(),
      amount: w.amount.toString(),
      status: w.status,
      target: w.targetName ?? w.targetUuid,
      targetUuid: w.targetUuid,
      publication: null,
      dcapiTxnId: w.dcapiTxnId?.toString() ?? null,
      error: w.error,
    })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const pageSize = 50;
  const total = merged.length;
  const rows = merged.slice((page - 1) * pageSize, page * pageSize);
  return { rows, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}
