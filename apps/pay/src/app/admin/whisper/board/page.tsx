import Link from "next/link";
import { clsx } from "clsx";
import { requireArea } from "@/lib/auth";
import { formatAdminDate } from "@/lib/admin-format";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { whisperPageWindow } from "@/lib/whisper/window";
import { getBoard, BOARD_SORTS } from "@/lib/whisper/board";
import { getCompetitors } from "@/lib/whisper/shops";
import { FACET_KEYS, facetParams, type Facets } from "@/lib/whisper/facets";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, Money, Num, SortTh, TableWrap, AdminEmpty, KpiGrid, Kpi } from "@/components/admin/ui";

export const metadata = { title: "Board · GnomeWhisper" };
export const dynamic = "force-dynamic";

const BASE = "/admin/whisper/board";

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const VIEWS = [
  { key: "", label: "All" },
  { key: "dormant", label: "Dormant signs" },
  { key: "unlisted", label: "Unlisted fills" },
] as const;

export default async function WhisperBoardPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireArea("whisper");
  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, one(v)])) as Record<string, string | undefined>;

  const facets: Facets = Object.fromEntries(
    FACET_KEYS.filter((k) => sp[k]?.trim()).map((k) => [k, sp[k]]),
  ) as Facets;

  const { window: w, months } = await whisperPageWindow({ period: sp.period, from: sp.from, to: sp.to });
  const [board, status, competitors] = await Promise.all([
    getBoard(w, facets, { sort: sp.sort, dir: sp.dir, limit: Number(sp.limit ?? "") || 100 }),
    getWhisperStatus(),
    getCompetitors(),
  ]);
  const rivalByItem = new Map(competitors.map((c) => [c.itemKey, c]));

  const view = sp.view ?? "";
  const rows = board.rows.filter((r) => (view === "dormant" ? r.dormant : view === "unlisted" ? r.unlisted : true));

  const href = (over: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...over })) if (v) p.set(k, v);
    return `${BASE}?${p.toString()}`;
  };
  const ledgerHref = (itemKey: string) => {
    const p = facetParams(facets, { item: itemKey, from: w.start.toISOString().slice(0, 10) });
    return `/admin/whisper/txns?${p.toString()}`;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="board" period={sp.period} />
        <div className="flex items-center gap-2">
          {/* The registry has its OWN as-of. A page-level freshness pill would imply
              the Treasury mirror's recency applies to the shop feed too. */}
          {board.signsAsOf ? (
            <Pill>signs {formatAdminDate(board.signsAsOf, "minute")}</Pill>
          ) : (
            <Pill tone="warn">no sign registry yet</Pill>
          )}
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
        </div>
      </div>

      <PeriodPicker basePath={BASE} active={sp.period ?? "all"} months={months} />

      <KpiGrid cols={4}>
        <Kpi label="Items on the board" value={<Num value={board.total} />} sub={`${board.counts.traded} traded`} />
        <Kpi label="With a sign" value={<Num value={board.counts.listed} />} />
        <Kpi
          label="Dormant signs"
          value={<Num value={board.counts.dormant} />}
          sub="posted, no fills this period"
          tone={board.counts.dormant > 0 ? "warn" : undefined}
        />
        <Kpi
          label="Unlisted fills"
          value={<Num value={board.counts.unlisted} />}
          sub="traded, no sign carries it"
          tone={board.counts.unlisted > 0 ? "warn" : undefined}
        />
      </KpiGrid>

      <div className="flex flex-wrap items-center gap-1">
        {VIEWS.map((v) => (
          <Link
            key={v.key}
            href={href({ view: v.key || undefined })}
            className={clsx("adm-btn", view === v.key && "pointer-events-none font-semibold text-[color:var(--adm-text)]")}
          >
            {v.label}
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <AdminEmpty>
          {board.signDay === null
            ? "The sign registry has not been mirrored yet. It fills in on the next worker tick."
            : "No items match this cut."}
        </AdminEmpty>
      ) : (
        <Section title="Board">
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <SortTh label="Item" col="item" sp={sp} basePath={BASE} />
                  <th className="num">Signs</th>
                  <th>Posted buy</th>
                  <th>Posted sell</th>
                  <th className="num">Sign stock</th>
                  <th className="num">Units in</th>
                  <th className="num">Units out</th>
                  <th className="num">Rungs</th>
                  <SortTh label="Cash" col="net" sp={sp} basePath={BASE} numeric />
                  <SortTh label="Cover" col="cover" sp={sp} basePath={BASE} numeric />
                  <th>Competition</th>
                  <SortTh label="Last fill" col="lastTraded" sp={sp} basePath={BASE} />
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.itemKey}>
                    <td className="max-w-[16rem] truncate">
                      <Link href={`/admin/whisper/trade/${encodeURIComponent(r.itemKey)}`} className="adm-link">
                        {r.itemName ?? r.itemKey}
                      </Link>
                      {r.sector && <span className="ml-1 text-[0.62rem] adm-faint">{r.sector}</span>}
                    </td>
                    <td className="num">
                      {r.signs === 0 ? (
                        <span className="adm-faint">.</span>
                      ) : (
                        <span title={`${r.buySide} posting a buy side, ${r.sellSide} posting a sell side`}>
                          {r.signs}
                          <span className="adm-faint">
                            {" "}
                            {r.buySide}/{r.sellSide}
                          </span>
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-xs">{range(r.postedBuyLo, r.postedBuyHi)}</td>
                    <td className="whitespace-nowrap text-xs">{range(r.postedSellLo, r.postedSellHi)}</td>
                    <td className="num" title={r.stockAt ? `upstream saw this at ${r.stockAt.toISOString()}` : undefined}>
                      {r.signStock === null ? <span className="adm-faint">.</span> : <Num value={r.signStock} />}
                    </td>
                    <td className="num adm-dim">{r.unitsIn || <span className="adm-faint">.</span>}</td>
                    <td className="num adm-dim">{r.unitsOut || <span className="adm-faint">.</span>}</td>
                    <td className="num adm-dim">{r.rungsFired || <span className="adm-faint">.</span>}</td>
                    <td className="num">
                      {r.fills === 0 ? (
                        <span className="adm-faint">.</span>
                      ) : (
                        <Link href={ledgerHref(r.itemKey)} className="adm-link">
                          <Money amount={r.cash} />
                        </Link>
                      )}
                    </td>
                    <td className="num adm-dim">{r.daysOfCover ?? <span className="adm-faint">.</span>}</td>
                    {/* Computed with OUR OWN signs excluded upstream. Ranking against a
                        figure that includes them is a tautology wherever we are the
                        only seller, which on this book is most of it. */}
                    <td className="whitespace-nowrap text-xs">
                      <Rival row={rivalByItem.get(r.itemKey)} />
                    </td>
                    <td className="whitespace-nowrap adm-dim">
                      {r.lastTradedAt ? (
                        <span title={r.lastTradedAt.toISOString()}>{r.daysSinceTrade}d</span>
                      ) : (
                        <span className="adm-faint">never</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">
                      <div className="flex flex-wrap gap-1">
                        {r.dormant && <Pill tone="warn">dormant</Pill>}
                        {r.unlisted && <Pill tone="warn">unlisted</Pill>}
                        {r.flags.map((f) => (
                          <Pill key={f}>{f}</Pill>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Section>
      )}

      <div className="flex flex-wrap items-start gap-2 text-xs adm-faint">
        <Pill>competition</Pill>
        <span className="max-w-4xl">
          Every competitive figure excludes our own signs before it is aggregated. A cheapest-seller badge computed against
          a market figure that includes us is true by construction wherever nobody else sells the item, and uncontested is
          said as itself rather than dressed up as a win.
        </span>
      </div>

      <div className="flex flex-wrap items-start gap-2 text-xs adm-faint">
        <Pill>union</Pill>
        <span className="max-w-4xl">
          Every item that traded in this period, plus every item a sign carries in any state. Sign stock is what sits on the
          signs and is never inventory: the estate holds goods this feed cannot see. Cover divides sign stock by this
          period&apos;s own outflow rate, and is blank where nothing sold. A posted buy of 0.00 upstream is a disabled buy
          side, so it is not counted as a posted price.
        </span>
      </div>
    </div>
  );
}

function range(lo: string | null, hi: string | null) {
  if (lo === null && hi === null) return <span className="adm-faint">.</span>;
  const l = trim(lo);
  const h = trim(hi);
  return l === h ? <span>{l}</span> : <span>{`${l} to ${h}`}</span>;
}

/** Posted prices are Decimal(18,2) upstream but arrive with trailing zeros from the
 *  ::text cast, and a ladder reads better without them. Never money-formatted: these
 *  are rungs, not amounts. */
function trim(v: string | null): string {
  if (v === null) return "-";
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : v;
}

export { BOARD_SORTS };

const RANK_TONE = { cheapest: "pos", undercut: "neg", uncontested: undefined } as const;

/** Where we sit against everyone else on this item, or a stated reason there is no
 *  ranking to give. */
function Rival({ row }: { row: ReturnType<typeof Map.prototype.get> }) {
  if (!row) return <span className="adm-faint">not framed yet</span>;
  const r = row as {
    competingShops: number;
    cheapestBuy: string | null;
    ourBuy: string | null;
    buyRank: "cheapest" | "undercut" | "uncontested" | null;
  };
  if (r.buyRank === null) {
    // No posted buy of ours, or nothing live to compare against. Both are absences, and
    // neither is a rank.
    return <span className="adm-faint">{r.competingShops} others</span>;
  }
  return (
    <span className="flex items-center gap-1">
      <Pill tone={RANK_TONE[r.buyRank]}>{r.buyRank}</Pill>
      {r.buyRank !== "uncontested" && (
        <span className="adm-faint">
          {r.competingShops} others{r.cheapestBuy ? `, best ${Number(r.cheapestBuy)}` : ""}
        </span>
      )}
    </span>
  );
}
