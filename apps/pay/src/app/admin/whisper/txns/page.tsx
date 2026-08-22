import Link from "next/link";
import { clsx } from "clsx";
import { requireArea } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { formatAdminDate } from "@/lib/admin-format";
import { getWhisperStatus } from "@/lib/whisper/queries";
import {
  FILTER_KEYS,
  JOURNAL_CLASSES,
  JOURNAL_TRADE_KINDS,
  getJournalPage,
  getPostingDetail,
  parseGrain,
  type JournalFilters,
} from "@/lib/whisper/journal-data";
import { WhisperTabs, Freshness } from "@/components/admin/whisper-tabs";
import {
  AutoSubmitSelect,
  Section,
  Pill,
  Money,
  Delta,
  Num,
  SortTh,
  Pagination,
  TableWrap,
} from "@/components/admin/ui";

export const metadata = { title: "Ledger · GnomeWhisper" };
export const dynamic = "force-dynamic";

const BASE = "/admin/whisper/txns";

// Next 16 hands `?memo=a&memo=b` back as string[], and .trim() on an array throws.
type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const LINK_KEYS = [...FILTER_KEYS, "grain", "gap", "rollup", "sort", "dir", "page", "acct", "posting"] as const;

function selectOptions(values: readonly string[], allLabel: string, label?: (v: string) => string) {
  return [{ value: "", label: allLabel }, ...values.map((v) => ({ value: v, label: label ? label(v) : v }))];
}

export default async function WhisperLedgerPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireArea("whisper");
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;

  // Three grains, not a boolean. `rollup=events` still parses for old links.
  const grain = parseGrain(sp.grain ?? (sp.rollup === "events" ? "events" : undefined));
  const rollup = grain !== "raw";
  const gapSeconds = Number(sp.gap ?? "") || undefined;
  const filters: JournalFilters = {
    account: sp.account,
    cls: sp.cls,
    tradeKind: sp.tradeKind,
    counterparty: sp.counterparty,
    item: sp.item,
    memo: sp.memo,
    from: sp.from,
    to: sp.to,
  };

  const [data, detail, status, accounts] = await Promise.all([
    getJournalPage({ filters, page: Number(sp.page ?? "1") || 1, sort: sp.sort, dir: sp.dir, grain, gapSeconds }),
    // Selection is keyed on `acct`, deliberately NOT the `account` filter key:
    // sharing them would make opening a row from an unfiltered page silently apply
    // an account filter.
    sp.posting ? getPostingDetail(sp.acct, sp.posting, rollup) : Promise.resolve(null),
    getWhisperStatus(),
    prisma.whisperAccount.findMany({ orderBy: { accountId: "asc" } }),
  ]);

  /** The only href builder on this page. 144 of 362 itemName values contain a
   *  literal '#' and 41 counterparty values a bare '%', so string interpolation
   *  truncates or corrupts silently. Values go in raw; SortTh and Pagination call
   *  URLSearchParams.set() themselves, so pre-encoding would double-encode. */
  const href = (over: Partial<Record<(typeof LINK_KEYS)[number], string | undefined>>): string => {
    const p = new URLSearchParams();
    for (const k of LINK_KEYS) {
      const v = k in over ? over[k] : sp[k];
      if (v) p.set(k, v);
    }
    const s = p.toString();
    return s ? `${BASE}?${s}` : BASE;
  };

  const filterEntries = Object.entries(filters).filter(([, v]) => v?.trim()) as [string, string][];
  // A re-sort invalidates the selection's position on the page, so drop it.
  // data.sort/data.dir are the validated values, never the raw params: an undefined
  // dir makes the first click on the active column jump to asc.
  const sortSp: Record<string, string | undefined> = {
    ...Object.fromEntries(filterEntries),
    grain: grain === "raw" ? undefined : grain,
    gap: sp.gap,
    sort: data.sort,
    dir: data.dir,
  };
  // Paging keeps the selection so the panel does not close under the user.
  const pageSp = { ...sortSp, acct: sp.acct, posting: sp.posting };
  const exportQs = new URLSearchParams(filterEntries).toString();

  // class -> tradeKind is a strict hierarchy, so pairing a non-trade class with a
  // trade kind is provably empty. Make it unreachable rather than returning zero rows.
  const tradeKindEnabled = !sp.cls || sp.cls === "TRADE_SALE" || sp.cls === "TRADE_BUY";
  const cols = rollup ? 11 : 10;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="txns" />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      {detail && (
        <Section
          title={`Posting ${detail.head.postingId}`}
          right={
            <Link href={href({ acct: undefined, posting: undefined })} className="adm-btn">
              Close
            </Link>
          }
        >
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 p-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                ["Settled", formatAdminDate(detail.head.settledAt, "minute")],
                ["Account", `${detail.head.accountLabel} (${detail.head.accountId})`],
                ["Amount", detail.head.amount],
                ["Class", detail.head.cls],
                ["Trade kind", detail.head.tradeKind ?? "-"],
                ["Posting id", detail.head.postingId],
                ["Txn id", detail.head.txnId ?? "-"],
                ["Item", detail.head.itemName ?? "-"],
                ["Qty", detail.head.qty == null ? "-" : String(detail.head.qty)],
                ["Unit price", detail.head.unitPrice ?? "-"],
                ["Plugin", detail.head.pluginSystem ?? "-"],
                ["Initiator", detail.head.initiatorUuid ?? "-"],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <span className="w-24 shrink-0 adm-faint">{k}</span>
                <span className="adm-num break-all">{v}</span>
              </div>
            ))}
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
              <span className="w-24 shrink-0 adm-faint">Memo</span>
              <span className="break-all">{detail.head.memo ?? "-"}</span>
            </div>
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
              <span className="w-24 shrink-0 adm-faint">Counterparty</span>
              <span className="break-all">{detail.head.counterparty ?? "-"}</span>
            </div>
          </div>

          {detail.otherLeg && (
            <div className="border-t border-[color:var(--adm-border)] p-3 text-xs">
              <span className="adm-faint">Other leg </span>
              <Link href={href({ acct: detail.otherLeg.accountId, posting: detail.otherLeg.postingId })} className="adm-btn">
                {detail.otherLeg.accountLabel} <Delta amount={detail.otherLeg.amount} />
              </Link>
            </div>
          )}

          {detail.fragments.length > 1 && (
            <TableWrap>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Posting</th>
                    <th>Counterparty</th>
                    <th className="num">Qty</th>
                    <th className="num">Amount</th>
                    <th>Memo</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.fragments.map((f) => (
                    <tr key={f.id}>
                      <td className="adm-num">{f.postingId}</td>
                      <td className="max-w-[14rem] truncate" title={f.counterparty ?? ""}>
                        {f.counterparty ?? "-"}
                      </td>
                      <td className="num">{f.qty == null ? "-" : <Num value={f.qty} />}</td>
                      <td className="num">
                        <Delta amount={f.amount} />
                      </td>
                      <td className="max-w-[22rem] truncate" title={f.memo ?? ""}>
                        {f.memo ?? "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Section>
      )}

      <Section
        title={`${data.total.toLocaleString("en-US")} ${grain === "raw" ? "postings" : grain === "events" ? "fills" : `visits at ${data.gapSeconds}s`}`}
        right={
          <div className="flex items-center gap-1">
            {(["raw", "events", "sessions"] as const).map((g) => (
              <Link
                key={g}
                href={href({
                  grain: g === "raw" ? undefined : g,
                  rollup: undefined,
                  page: undefined,
                  acct: undefined,
                  posting: undefined,
                })}
                className={clsx("adm-btn", grain === g && "pointer-events-none font-semibold text-[color:var(--adm-text)]")}
              >
                {g === "raw" ? "Postings" : g === "events" ? "Fills" : "Visits"}
              </Link>
            ))}
            {grain === "sessions" && (
              <form method="get" className="flex items-center gap-1">
                {Object.entries(sortSp).map(([k, v]) =>
                  v && k !== "gap" ? <input key={k} type="hidden" name={k} value={v} /> : null,
                )}
                <input
                  name="gap"
                  defaultValue={String(data.gapSeconds)}
                  className="adm-input w-16"
                  aria-label="Gap seconds"
                  inputMode="numeric"
                />
                <button type="submit" className="adm-btn">
                  s gap
                </button>
              </form>
            )}
            <a href={exportQs ? `${BASE}/export?${exportQs}` : `${BASE}/export`} className="adm-btn">
              Export CSV
            </a>
          </div>
        }
      >
        <div className="p-3">
          {/* A GET submit replaces the whole query string, so sort, dir and rollup
              need hidden inputs or every Filter click silently loses them. page,
              acct and posting are dropped on purpose. */}
          <form method="get" className="flex flex-wrap items-end gap-2">
            <label className="text-[0.62rem] adm-faint">
              From
              <input type="date" name="from" defaultValue={sp.from ?? ""} className="adm-input block" />
            </label>
            <label className="text-[0.62rem] adm-faint">
              To
              <input type="date" name="to" defaultValue={sp.to ?? ""} className="adm-input block" />
            </label>
            <AutoSubmitSelect
              name="account"
              defaultValue={sp.account ?? ""}
              aria-label="Account"
              options={selectOptions(
                accounts.map((a) => String(a.accountId)),
                "all accounts",
                (v) => accounts.find((a) => String(a.accountId) === v)?.label ?? v,
              )}
            />
            <AutoSubmitSelect
              name="cls"
              defaultValue={sp.cls ?? ""}
              aria-label="Class"
              options={selectOptions(JOURNAL_CLASSES, "all classes")}
            />
            <AutoSubmitSelect
              name="tradeKind"
              defaultValue={tradeKindEnabled ? (sp.tradeKind ?? "") : ""}
              aria-label="Trade kind"
              disabled={!tradeKindEnabled}
              options={selectOptions(JOURNAL_TRADE_KINDS, "all kinds")}
            />
            <input
              name="counterparty"
              defaultValue={sp.counterparty ?? ""}
              placeholder="counterparty"
              className="adm-input"
              autoComplete="off"
            />
            <input name="item" defaultValue={sp.item ?? ""} placeholder="item" className="adm-input" autoComplete="off" />
            <input name="memo" defaultValue={sp.memo ?? ""} placeholder="memo" className="adm-input" autoComplete="off" />
            <input type="hidden" name="sort" value={data.sort} />
            <input type="hidden" name="dir" value={data.dir} />
            {grain !== "raw" && <input type="hidden" name="grain" value={grain} />}
            {grain === "sessions" && sp.gap && <input type="hidden" name="gap" value={sp.gap} />}
            <button type="submit" className="adm-btn">
              Filter
            </button>
            {filterEntries.length > 0 && (
              <Link href={BASE} className="adm-btn">
                Reset
              </Link>
            )}
          </form>
        </div>

        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Time" col="time" sp={sortSp} basePath={BASE} />
                <SortTh label="Account" col="account" sp={sortSp} basePath={BASE} />
                <SortTh label="Class" col="class" sp={sortSp} basePath={BASE} />
                <th>Kind</th>
                {rollup ? (
                  <th>Counterparty</th>
                ) : (
                  <SortTh label="Counterparty" col="counterparty" sp={sortSp} basePath={BASE} />
                )}
                <SortTh label="Item" col="item" sp={sortSp} basePath={BASE} />
                <SortTh label="Qty" col="qty" sp={sortSp} basePath={BASE} numeric />
                <th className="num">Unit</th>
                <SortTh label="Amount" col="amount" sp={sortSp} basePath={BASE} numeric />
                {rollup && <SortTh label="Frags" col="frags" sp={sortSp} basePath={BASE} numeric />}
                <th>Memo</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.length === 0 ? (
                <tr>
                  <td colSpan={cols} className="p-6 text-center adm-faint">
                    No matching postings.
                  </td>
                </tr>
              ) : (
                data.rows.map((r) => {
                  const selected = sp.acct === r.accountId && sp.posting === r.groupKey;
                  return (
                    <tr key={r.id} className={clsx(selected && "bg-[color:var(--adm-surface-2)]")}>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(r.settledAt, "minute")}</td>
                      <td className="whitespace-nowrap text-[0.7rem]">{r.accountLabel}</td>
                      <td className="adm-num text-[0.7rem]">{r.cls}</td>
                      <td className="adm-num adm-faint text-[0.7rem]">{r.tradeKind ?? "-"}</td>
                      {/* MIN(counterparty) of a mixed group attributes a whole sale to
                          one buyer, so a mixed group shows the count instead. */}
                      <td className="max-w-[14rem] truncate" title={r.counterparty ?? ""}>
                        {r.counterpartyCount > 1 ? `${r.counterpartyCount} parties` : (r.counterparty ?? "-")}
                      </td>
                      <td className="max-w-[12rem] truncate" title={r.itemName ?? ""}>
                        {r.itemName ?? "-"}
                      </td>
                      <td className="num">{r.qty == null ? "-" : <Num value={r.qty} />}</td>
                      {/* 6dp, so Money (which groups but does not force 2dp), never
                          formatMoney, which would render 0.00 on 28 prod rows. */}
                      <td className="num">{r.unitPrice == null ? "-" : <Money amount={r.unitPrice} />}</td>
                      <td className="num">
                        <Delta amount={r.amount} />
                      </td>
                      {rollup && <td className="num">{r.frags > 1 ? <Num value={r.frags} /> : "-"}</td>}
                      <td className="max-w-[22rem] truncate" title={r.memo ?? ""}>
                        <Link href={href({ acct: r.accountId, posting: r.groupKey })} prefetch={false}>
                          {r.memoCount > 1 ? `${r.memoCount} memos` : (r.memo || "-")}
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </TableWrap>

        <div className="p-3">
          <Pagination page={data.page} totalPages={data.totalPages} basePath={BASE} sp={pageSp} />
        </div>
      </Section>

      {rollup && (
        <div className="flex flex-wrap items-center gap-2 text-xs adm-faint">
          <Pill>events</Pill>
          <span>
            Same-second fragments of one fill are collapsed. Non-trade postings are never grouped, so a vault withdrawal
            and a deposit at the same second stay separate rows.
          </span>
        </div>
      )}
    </div>
  );
}
