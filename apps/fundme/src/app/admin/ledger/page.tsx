import Link from "next/link";
import { clsx } from "clsx";
import { requireArea } from "@/lib/auth";
import {
  getLedgerPage,
  getTxnDetail,
  LEDGER_TXN_TYPES,
  LEDGER_ACCOUNT_TYPES,
  type LedgerSort,
  type SortDir,
} from "@/lib/admin-analytics";
import { Section, Money, Delta, Pagination, SortTh, group } from "@/components/admin/ui";
import { AutoSubmitSelect } from "@/components/auto-submit-select";
import { isSiteAdmin } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { setTxnCategoryAction } from "@/lib/actions/txn-category";

export const dynamic = "force-dynamic";
const BASE = "/admin/ledger";

const opt = (vals: string[], allLabel: string) => [{ value: "", label: allLabel }, ...vals.map((v) => ({ value: v, label: v }))];

export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; account?: string; sign?: string; q?: string; page?: string; txn?: string; sort?: string; dir?: string }>;
}) {
  const me = await requireArea("ledger");
  const sp = await searchParams;
  const page = Number(sp.page ?? "1") || 1;
  const [data, detail] = await Promise.all([
    getLedgerPage({ type: sp.type, account: sp.account, sign: sp.sign, q: sp.q, page, sort: sp.sort as LedgerSort | undefined, dir: sp.dir as SortDir | undefined }),
    sp.txn ? getTxnDetail(sp.txn) : Promise.resolve(null),
  ]);

  // A manual firm outflow (OPERATING/FEE debit -> EXTERNAL credit) needs human
  // coding as an expense vs a capital distribution; operational admins can classify
  // it here so the Statement of Activities places it on the right line.
  const category = detail ? await prisma.txnCategory.findUnique({ where: { txnId: detail.id } }) : null;
  const isManualOutflow =
    !!detail &&
    detail.type === "ADJUSTMENT" &&
    detail.postings.some((p) => p.type === "EXTERNAL" && Number(p.amount) > 0) &&
    detail.postings.some((p) => (p.type === "OPERATING" || p.type === "FEE") && Number(p.amount) < 0);
  const canClassify = isSiteAdmin(me.role) && isManualOutflow;

  // Preserve active filters AND the active sort when building row + page links.
  const base = new URLSearchParams();
  for (const k of ["type", "account", "sign", "q"] as const) if (sp[k]) base.set(k, sp[k]!);
  if (data.sort !== "time") base.set("sort", data.sort);
  if (data.dir !== "desc") base.set("dir", data.dir);
  const filterQs = base.toString();
  const sortSp: Record<string, string | undefined> = { type: sp.type, account: sp.account, sign: sp.sign, q: sp.q, sort: data.sort, dir: data.dir };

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
            {detail.createdAt.replace("T", " ").slice(0, 19)} · {detail.memo || "-"}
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

          {canClassify && (
            <div className="mt-3 pt-2 border-t border-[var(--adm-border)]">
              <div className="adm-section-title mb-1">Accounting classification</div>
              <p className="adm-faint text-[0.68rem] mb-2 max-w-2xl">
                Code this manual firm outflow for the Statement of Activities. An expense (e.g. a government fine)
                reduces operating results; a capital distribution reduces net assets outside operations.
              </p>
              <form action={setTxnCategoryAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="txnId" value={detail.id} />
                <label className="text-[0.62rem] adm-faint">
                  Class
                  <select name="category" defaultValue={category?.category ?? "expense"} className="adm-select block">
                    <option value="expense">Expense</option>
                    <option value="distribution">Capital distribution</option>
                  </select>
                </label>
                <input name="label" defaultValue={category?.label ?? "Fines and penalties"} placeholder="statement line" className="adm-input" autoComplete="off" />
                <input name="note" defaultValue={category?.note ?? ""} placeholder="note / detail" className="adm-input flex-1 min-w-[12rem]" autoComplete="off" />
                <button type="submit" className="adm-btn">Save</button>
              </form>
              {category && (
                <p className="adm-faint text-[0.62rem] mt-1">
                  Current: {category.category} · {category.label}
                  {category.note ? ` · ${category.note}` : ""}
                </p>
              )}
            </div>
          )}
        </Section>
      )}

      <Section
        title="Ledger"
        right={<span className="adm-faint text-xs adm-num">{group(data.total)} postings</span>}
      >
        <form method="get" className="flex flex-wrap gap-2 mb-3">
          <AutoSubmitSelect name="type" defaultValue={sp.type ?? ""} aria-label="Txn type" options={opt(LEDGER_TXN_TYPES, "All types")} className="adm-select" />
          <AutoSubmitSelect name="account" defaultValue={sp.account ?? ""} aria-label="Account" options={opt(LEDGER_ACCOUNT_TYPES, "All accounts")} className="adm-select" />
          <AutoSubmitSelect
            name="sign"
            defaultValue={sp.sign ?? ""}
            aria-label="Direction"
            options={[
              { value: "", label: "Any direction" },
              { value: "pos", label: "Credits (+)" },
              { value: "neg", label: "Debits (−)" },
            ]}
            className="adm-select"
          />
          <input name="q" defaultValue={sp.q ?? ""} placeholder="memo..." className="adm-input flex-1 min-w-[10rem]" autoComplete="off" />
          <input type="hidden" name="sort" value={data.sort} />
          <input type="hidden" name="dir" value={data.dir} />
          <button type="submit" className="adm-btn">Filter</button>
          {filterQs && (
            <Link href={BASE} className="adm-btn">Reset</Link>
          )}
        </form>

        <div className="overflow-x-auto">
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Time" col="time" sp={sortSp} basePath={BASE} />
                <th>Type</th>
                <th>Memo</th>
                <th>Account</th>
                <SortTh label="Amount" col="amount" sp={sortSp} basePath={BASE} numeric />
                <SortTh label="Balance after" col="balance" sp={sortSp} basePath={BASE} numeric />
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => {
                const href = `${BASE}?txn=${r.txnId}${filterQs ? `&${filterQs}` : ""}`;
                return (
                  <tr key={r.id} className={clsx(sp.txn === r.txnId && "bg-[var(--adm-surface-2)]")}>
                    <td className="adm-num adm-dim whitespace-nowrap">{r.time.replace("T", " ").slice(2, 16)}</td>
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
                <tr>
                  <td colSpan={6} className="adm-dim text-center py-3">No matching postings.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3">
          <Pagination page={data.page} totalPages={data.totalPages} basePath={BASE} sp={sortSp} />
        </div>
      </Section>
    </>
  );
}
