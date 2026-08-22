import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { formatMoney, money } from "@/lib/money";
import { LocalDate } from "@/components/local-date";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";

export const metadata = { title: "Transaction history" };

const PAGE_SIZE = 30;

/** The full wallet ledger, paginated: every posting that touched this user's
 *  account, with dates. The wallet page shows only the latest 15. */
export default async function WalletHistoryPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const user = await requireUser();
  const page = Math.max(1, Number((await searchParams).page ?? "1") || 1);

  const rows = await prisma.ledgerPosting.findMany({
    where: { account: { userId: user.id } },
    orderBy: { txn: { createdAt: "desc" } },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE + 1,
    select: { id: true, amount: true, txn: { select: { type: true, memo: true, createdAt: true } } },
  });
  const hasMore = rows.length > PAGE_SIZE;
  const postings = rows.slice(0, PAGE_SIZE);

  return (
    <PageShell width="reading" className="space-y-6">
      <div>
        <Link href="/wallet" className="gf-link text-sm">
          ← Wallet
        </Link>
        <div className="mt-2">
          <PageHeader title="Transaction history" />
        </div>
      </div>

      {postings.length === 0 ? (
        <EmptyState>
          {page > 1 ? (
            <>
              Nothing this far back.{" "}
              <Link href="/wallet/history" className="gf-link">
                Back to latest →
              </Link>
            </>
          ) : (
            "No transactions yet."
          )}
        </EmptyState>
      ) : (
        <ul className="gf-card divide-y divide-[var(--gf-border)]">
          {postings.map((p) => {
            const d = money(p.amount.toString());
            const neg = d.isNegative();
            return (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 text-[var(--gf-muted)]">
                  <span className="text-xs text-[var(--gf-faint)] tabular-nums mr-2">
                    <LocalDate iso={p.txn.createdAt.toISOString()} />
                  </span>
                  <span className="gf-badge mr-2">{p.txn.memo?.startsWith("Transfer:") ? "TRANSFER" : p.txn.type}</span>
                  <span className="break-words">{p.txn.memo}</span>
                </span>
                <span className={`tabular-nums font-semibold shrink-0 ${neg ? "text-[var(--gf-danger)]" : "text-[var(--gf-primary-dark)]"}`}>
                  {neg ? "-" : "+"}${formatMoney(d.abs())}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {(hasMore || page > 1) && (
        <div className="flex items-center justify-between text-sm">
          {page > 1 ? (
            <Link href={page === 2 ? "/wallet/history" : `/wallet/history?page=${page - 1}`} className="gf-link">
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          {hasMore && (
            <Link href={`/wallet/history?page=${page + 1}`} className="gf-link">
              Older →
            </Link>
          )}
        </div>
      )}
    </PageShell>
  );
}
