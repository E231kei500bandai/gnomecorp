import "@/lib/server-guard";
import { prisma } from "@/lib/db";

export const INGEST_KINDS = [
  "DEPOSIT",
  "VERIFICATION",
  "FIRM_REVENUE",
  "UNATTRIBUTED",
  "WITHDRAWAL_CONFIRM",
  "PUBLICATION_PAYOUT_CONFIRM",
  "FIRM_WITHDRAWAL_CONFIRM",
  "FIRM_OUTFLOW",
  "IGNORED",
];

export async function getIngestionStream(opts: { kind?: string; page?: number }) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 60;
  const where = opts.kind && INGEST_KINDS.includes(opts.kind) ? { kind: opts.kind } : {};
  const [rows, total] = await Promise.all([
    prisma.processedPosting.findMany({ where, orderBy: { postingId: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.processedPosting.count({ where }),
  ]);
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    rows: rows.map((p) => ({
      postingId: p.postingId.toString(),
      txnId: p.txnId?.toString() ?? null,
      kind: p.kind,
      amount: p.amount?.toString() ?? null,
      initiatorUuid: p.initiatorUuid,
      resolved: p.resolvedAt != null,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}

export interface UnattributedRow {
  postingId: string;
  amount: string;
  initiatorUuid: string | null;
  createdAt: string;
  suggestion: { userId: string; label: string; basis: string } | null;
  ambiguous: boolean;
}

/**
 * Parked UNATTRIBUTED deposits, each with a best-guess owner: the payer's existing
 * link, else the single user whose lapsed verification reserved this exact (unique)
 * amount. If an amount matches challenges from >1 user it's flagged `ambiguous`
 * (no suggestion) so the admin chooses explicitly.
 */
export async function getUnattributedWithSuggestions(): Promise<UnattributedRow[]> {
  const rows = await prisma.processedPosting.findMany({
    where: { kind: "UNATTRIBUTED", resolvedAt: null },
    orderBy: { postingId: "desc" },
    take: 50,
  });

  const out: UnattributedRow[] = [];
  for (const p of rows) {
    const row: UnattributedRow = {
      postingId: p.postingId.toString(),
      amount: p.amount?.toString() ?? "0.00",
      initiatorUuid: p.initiatorUuid,
      createdAt: p.createdAt.toISOString(),
      suggestion: null,
      ambiguous: false,
    };

    if (p.initiatorUuid) {
      const link = await prisma.minecraftLink.findUnique({
        where: { uuid: p.initiatorUuid },
        select: { userId: true, status: true, user: { select: { displayName: true, name: true } } },
      });
      if (link && link.status === "ACTIVE") {
        row.suggestion = {
          userId: link.userId,
          label: link.user?.displayName ?? link.user?.name ?? link.userId.slice(0, 8),
          basis: "payer already linked",
        };
      }
    }

    if (!row.suggestion && p.amount) {
      const vs = await prisma.linkVerification.findMany({
        where: { amount: p.amount, status: { in: ["PENDING", "EXPIRED"] } },
        select: { userId: true, user: { select: { displayName: true, name: true } } },
        orderBy: { createdAt: "desc" },
      });
      const distinct = [...new Set(vs.map((v) => v.userId))];
      if (distinct.length === 1) {
        const v = vs[0];
        row.suggestion = {
          userId: v.userId,
          label: v.user?.displayName ?? v.user?.name ?? v.userId.slice(0, 8),
          basis: `lapsed $${row.amount} challenge`,
        };
      } else if (distinct.length > 1) {
        row.ambiguous = true;
      }
    }

    out.push(row);
  }
  return out;
}
