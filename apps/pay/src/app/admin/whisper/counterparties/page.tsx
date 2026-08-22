import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { whisperPageWindow } from "@/lib/whisper/window";
import { formatAdminDate } from "@/lib/admin-format";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { getPartyPage } from "@/lib/whisper/parties";
import { rowsetHref } from "@/lib/whisper/rowset";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, Money, Delta, Num, SortTh, Pagination, TableWrap } from "@/components/admin/ui";

export const metadata = { title: "Counterparties · GnomeWhisper" };
export const dynamic = "force-dynamic";

const BASE = "/admin/whisper/counterparties";
type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function WhisperCounterpartiesPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireArea("whisper");
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;

  const { window: w, months } = await whisperPageWindow(sp);
  const [page, status] = await Promise.all([
    getPartyPage(w, {
      q: sp.q,
      sort: sp.sort,
      dir: sp.dir,
      page: Number(sp.page ?? "1") || 1,
      pageSize: Number(sp.pageSize ?? "") || undefined,
      minAbs: sp.minAbs,
    }),
    getWhisperStatus(),
  ]);

  const period = w.period.key;
  // sort/page links carry the period and the search; a re-sort drops the page.
  const state: Record<string, string | undefined> = { ...sp, sort: page.sort, dir: page.dir, period };
  const sortSp = { ...state, page: undefined };
  const exportQs = new URLSearchParams(
    Object.entries({ q: page.q, sort: page.sort, dir: page.dir, minAbs: sp.minAbs, period }).filter(([, v]) => v) as [string, string][],
  ).toString();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="counterparties" period={period} />
        <div className="flex items-center gap-2">
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
          <PeriodPicker basePath={BASE} active={period} months={months} />
        </div>
      </div>

      <Section
        title={`${page.total.toLocaleString("en-US")} counterparties, ${w.period.label}`}
        right={
          <a href={exportQs ? `${BASE}/export?${exportQs}` : `${BASE}/export`} className="adm-btn">
            Export CSV
          </a>
        }
      >
        <div className="p-3">
          {/* Hidden sort/dir/period, or a search submit silently drops them. */}
          <form method="get" action={BASE} className="flex flex-wrap items-end gap-2">
            <input name="q" defaultValue={page.q} placeholder="search name" className="adm-input" autoComplete="off" />
            <label className="text-[0.62rem] adm-faint">
              Min gross
              <input name="minAbs" defaultValue={sp.minAbs ?? ""} placeholder="0" className="adm-input block" inputMode="decimal" />
            </label>
            <input type="hidden" name="sort" value={page.sort} />
            <input type="hidden" name="dir" value={page.dir} />
            <input type="hidden" name="period" value={period} />
            <button type="submit" className="adm-btn">
              Filter
            </button>
            {(page.q || sp.minAbs) && (
              <Link href={rowsetHref(BASE, {}, { }, ["period"])} className="adm-btn">
                Reset
              </Link>
            )}
          </form>
        </div>

        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <SortTh label="Counterparty" col="name" sp={sortSp} basePath={BASE} />
                <SortTh label="In" col="in" sp={sortSp} basePath={BASE} numeric />
                <SortTh label="Out" col="out" sp={sortSp} basePath={BASE} numeric />
                <SortTh label="Gross" col="gross" sp={sortSp} basePath={BASE} numeric />
                <th className="num">Share</th>
                <SortTh label="Net" col="net" sp={sortSp} basePath={BASE} numeric />
                <SortTh label="Txns" col="txns" sp={sortSp} basePath={BASE} numeric />
                <SortTh label="Last seen" col="lastSeen" sp={sortSp} basePath={BASE} />
                <th>Seen on</th>
              </tr>
            </thead>
            <tbody>
              {page.rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-6 text-center adm-faint">
                    No matching counterparties.
                  </td>
                </tr>
              ) : (
                page.rows.map((r) => (
                  <tr key={r.name}>
                    <td className="max-w-[18rem] truncate" title={r.name}>
                      <Link href={`/admin/whisper/txns?counterparty=${encodeURIComponent(r.name)}`} prefetch={false}>
                        {r.name}
                      </Link>
                    </td>
                    <td className="num">
                      <Money amount={r.in} />
                    </td>
                    <td className="num">
                      <Money amount={r.out} />
                    </td>
                    <td className="num">
                      <Money amount={r.gross} />
                    </td>
                    <td className="num adm-faint">{r.share ?? "-"}</td>
                    <td className="num">
                      <Delta amount={r.net} />
                    </td>
                    <td className="num">
                      <Num value={r.txns} />
                    </td>
                    <td className="adm-dim whitespace-nowrap">
                      {r.lastSeen ? (
                        <>
                          {formatAdminDate(r.lastSeen, "date")}
                          {r.quietDays !== null && r.quietDays >= 7 && (
                            <span className="ml-1 adm-warn">{r.quietDays}d</span>
                          )}
                        </>
                      ) : (
                        <span className="adm-faint">-</span>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {r.sources.map((s) => (
                          <Pill key={s}>{s}</Pill>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))
              )}
              {/* The page must foot to the total, or a ranked table cannot be told
                  apart from a truncated one. */}
              {!page.tail.complete && (
                <tr>
                  <td className="adm-faint">Remaining {page.tail.rows.toLocaleString("en-US")}</td>
                  <td className="num adm-faint">-</td>
                  <td className="num adm-faint">-</td>
                  <td className="num adm-faint">
                    <Money amount={page.tail.total} />
                  </td>
                  <td className="num adm-faint">-</td>
                  <td className="num adm-faint">-</td>
                  <td className="num adm-faint">-</td>
                  <td className="adm-faint">-</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </TableWrap>

        <div className="p-3">
          <Pagination page={page.page} totalPages={page.totalPages} basePath={BASE} sp={state} />
        </div>
      </Section>
    </div>
  );
}
