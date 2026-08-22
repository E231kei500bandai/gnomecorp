import Link from "next/link";
import { clsx } from "clsx";
import { requireArea } from "@/lib/auth";
import {
  getLedgerPage,
  getTxnDetail,
  LEDGER_TXN_TYPES,
  LEDGER_ACCOUNT_TYPES,
} from "@/lib/admin/ledger";
import { Section, Money, Delta, Pagination, AdminEmpty } from "@/components/admin/ui";
import { formatAdminDate, selectOptions, filterState } from "@/lib/admin-format";
import { group } from "@/lib/money";
import { AutoSubmitSelect } from "@/components/auto-submit-select";

export const dynamic = "force-dynamic";
const BASE = "/admin/ledger";

export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; account?: string; sign?: string; q?: string; page?: string; txn?: string }>;
}) {
  await requireArea("ledger");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const [data, detail] = await Promise.all([
    getLedgerPage({ type: sp.type, account: sp.account, sign: sp.sign, q: sp.q, page }),
    sp.txn ? getTxnDetail(sp.txn) : Promise.resolve(null),
  ]);

  // Preserve active filters when building row + page links.
  const base = new URLSearchParams();
  for (const k of ["type", "account", "sign", "q"] as const) if (sp[k]) base.set(k, sp[k]!);
  const filterQs = base.toString();
  const spForPager = filterState(sp, ["type", "account", "sign", "q"]);

  return (
    <>
      {detail && (
        <Section
          title={`Transaction ${detail.type}`}
          right={
            <Link href={`${BASE}${filterQs ? `?${filterQs}` : ""}`} className="adm-link text-xs">
              close
            </Link>
          }
        >
          <div className="text-xs adm-dim mb-2 adm-num">
            {formatAdminDate(detail.createdAt, "datetime")} · {detail.memo || "-"}
            {detail.metadata ? <span className="adm-faint"> · {detail.metadata}</span> : null}
          </div>
          <table className="adm-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Type</th>
                <th className="num">Amount</th>
                <th className="num">Balance after</th>
              </tr>
            </thead>
            <tbody>
              {detail.postings.map((p, i) => (
                <tr key={i}>
                  <td>{p.account}</td>
                  <td className="adm-faint">{p.type}</td>
                  <td className="num"><Delta amount={p.amount} /></td>
                  <td className="num"><Money amount={p.balanceAfter} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <Section
        title="Ledger"
        right={<span className="adm-faint text-xs adm-num">{group(data.total)} postings</span>}
      >
        <form method="get" className="flex flex-wrap gap-2 mb-3">
          <AutoSubmitSelect name="type" defaultValue={sp.type ?? ""} aria-label="Txn type" options={selectOptions(LEDGER_TXN_TYPES, "All types")} className="adm-select" />
          <AutoSubmitSelect name="account" defaultValue={sp.account ?? ""} aria-label="Account" options={selectOptions(LEDGER_ACCOUNT_TYPES, "All accounts")} className="adm-select" />
          <AutoSubmitSelect
            name="sign"
            defaultValue={sp.sign ?? ""}
            aria-label="Direction"
            options={[
              { value: "", label: "Any direction" },
              { value: "pos", label: "Credits (+)" },
              { value: "neg", label: "Debits (-)" },
            ]}
            className="adm-select"
          />
          <input name="q" defaultValue={sp.q ?? ""} placeholder="memo" className="adm-input flex-1 min-w-[10rem]" autoComplete="off" />
          <button type="submit" className="adm-btn">Filter</button>
          {filterQs && (
            <Link href={BASE} className="adm-btn">Reset</Link>
          )}
        </form>

        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Type</th>
                <th>Memo</th>
                <th>Account</th>
                <th className="num">Amount</th>
                <th className="num">Balance after</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => {
                const href = `${BASE}?txn=${r.txnId}${filterQs ? `&${filterQs}` : ""}`;
                return (
                  <tr key={r.id} className={clsx(sp.txn === r.txnId && "bg-[var(--adm-surface-2)]")}>
                    <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(r.time, "minute")}</td>
                    <td className="adm-num text-[0.7rem]">{r.type}</td>
                    <td className="max-w-[18rem] truncate">
                      <Link href={href} className="adm-link">{r.memo || "-"}</Link>
                    </td>
                    <td>
                      <span className="truncate">{r.account}</span>
                      <span className="adm-faint text-[0.6rem] ml-1 uppercase">{r.accountType}</span>
                    </td>
                    <td className="num"><Delta amount={r.amount} /></td>
                    <td className="num"><Money amount={r.balanceAfter} /></td>
                  </tr>
                );
              })}
              {data.rows.length === 0 && (
                <AdminEmpty colSpan={6}>No matching postings.</AdminEmpty>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3">
          <Pagination page={data.page} totalPages={data.totalPages} basePath={BASE} sp={spForPager} />
        </div>
      </Section>
    </>
  );
}
