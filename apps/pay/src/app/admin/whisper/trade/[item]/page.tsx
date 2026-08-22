import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { formatAdminDate } from "@/lib/admin-format";
import { getItemDetail } from "@/lib/whisper/item";
import { getRungs, getSignAttribution, type Rung } from "@/lib/whisper/board";
import { getMirroredSigns } from "@/lib/whisper/shops";
import { getWhisperStatus } from "@/lib/whisper/queries";
import { whisperPageWindow } from "@/lib/whisper/window";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Kpi, KpiGrid, Pill, Money, Delta, Num, FlowBars, TableWrap, AdminEmpty } from "@/components/admin/ui";
import { money } from "@/lib/money";

export const dynamic = "force-dynamic";

/** Per-unit prices carry 4 to 6 decimals and are not totals, so they render grouped
 *  and mono without a currency mark. formatMoney would round several to 0.00. */
function Unit({ value }: { value: string | null }) {
  return value === null ? <span className="adm-faint">-</span> : <Num value={value} />;
}

interface PartyRow {
  name: string;
  paid: string;
  received: string;
  units: number;
  txns: number;
  lastSeen: Date | null;
}

function Parties({
  title,
  rows,
  column,
  amountOf,
}: {
  title: string;
  rows: PartyRow[];
  column: string;
  amountOf: (r: PartyRow) => string;
}) {
  return (
    <Section title={title}>
      {rows.length === 0 ? (
        <AdminEmpty>None in this period.</AdminEmpty>
      ) : (
        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <th>Counterparty</th>
                <th className="num">{column}</th>
                <th className="num">Units</th>
                <th className="num">Txns</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 15).map((r) => (
                <tr key={r.name}>
                  <td className="max-w-[16rem] truncate" title={r.name}>
                    <Link href={`/admin/whisper/txns?counterparty=${encodeURIComponent(r.name)}`} prefetch={false}>
                      {r.name}
                    </Link>
                  </td>
                  <td className="num">
                    <Money amount={amountOf(r)} />
                  </td>
                  <td className="num">
                    <Num value={r.units} />
                  </td>
                  <td className="num">
                    <Num value={r.txns} />
                  </td>
                  <td className="adm-dim whitespace-nowrap">
                    {r.lastSeen ? formatAdminDate(r.lastSeen, "date") : <span className="adm-faint">-</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Section>
  );
}

export default async function WhisperItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ item: string }>;
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  await requireArea("whisper");
  // Next decodes the path segment for us. 144 of 362 item names carry a literal '#'
  // and links to this page are built with URLSearchParams-style encoding, so the
  // raw name arrives intact here.
  const itemName = decodeURIComponent((await params).item);
  const { window: w, months } = await whisperPageWindow(await searchParams);
  const [item, status, rungs, signs] = await Promise.all([
    getItemDetail(itemName, w),
    getWhisperStatus(),
    getRungs(w, itemName),
    getMirroredSigns(),
  ]);
  const attribution = await getSignAttribution(w, itemName, signs.day);

  const backHref = `/admin/whisper/trade?period=${encodeURIComponent(w.period.key)}`;

  if (!item) {
    return (
      <div className="flex flex-col gap-6">
        <WhisperTabs active="trade" period={w.period.key} />
        <AdminEmpty>
          No postings for {itemName}. <Link href={backHref}>Back to Trade</Link>
        </AdminEmpty>
      </div>
    );
  }

  const ledgerHref = `/admin/whisper/txns?item=${encodeURIComponent(itemName)}`;
  const over =
    item.market?.bestBuy && item.totals.boughtQty > 0
      ? Number(money(item.totals.boughtSpend).div(item.totals.boughtQty).toString()) > Number(item.market.bestBuy) * 1.2
      : false;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="trade" period={w.period.key} />
        <div className="flex items-center gap-2">
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
          <PeriodPicker basePath={`/admin/whisper/trade/${encodeURIComponent(itemName)}`} active={w.period.key} months={months} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href={backHref} className="adm-btn">
          Trade
        </Link>
        <span className="adm-faint">/</span>
        <span className="font-medium">{item.itemName}</span>
        <Link href={ledgerHref} prefetch={false} className="adm-btn ml-auto">
          Open in Ledger
        </Link>
      </div>

      <Section title={w.period.label} bare>
        <KpiGrid cols={4}>
          <Kpi label="Bought" value={<Money amount={item.totals.boughtSpend} />} sub={`${item.totals.boughtQty.toLocaleString("en-US")} units`} />
          <Kpi label="Sold" value={<Money amount={item.totals.soldRevenue} />} sub={`${item.totals.soldQty.toLocaleString("en-US")} units`} />
          <Kpi
            label="Cash"
            value={<Delta amount={item.totals.cash} />}
            tone={item.totals.cash.startsWith("-") ? "neg" : "pos"}
            sub="not margin: there is no cost basis"
          />
          <Kpi
            label="Market floor"
            value={item.market?.bestBuy ? <Num value={item.market.bestBuy} /> : <span className="adm-faint">no market row</span>}
            tone={over ? "warn" : undefined}
            sub={item.market ? `as of ${formatAdminDate(item.market.syncedAt, "date")}` : "not in the 6h mirror"}
          />
        </KpiGrid>
      </Section>

      <Section title="Activity by day" bare>
        <div className="adm-card p-3">
          <FlowBars
            height={112}
            upLabel="Sold"
            downLabel="Bought"
            data={item.days.map((d) => ({ label: d.day, up: d.sold, down: d.bought }))}
          />
        </div>
      </Section>

      <Section title="By book">
        <TableWrap>
          <table className="adm-table">
            <thead>
              <tr>
                <th>Book</th>
                <th className="num">Sold qty</th>
                <th className="num">Sold</th>
                <th className="num">Avg sale</th>
                <th className="num">Bought qty</th>
                <th className="num">Bought</th>
                <th className="num">Avg buy</th>
                <th className="num">Cash</th>
              </tr>
            </thead>
            <tbody>
              {item.books.map((b) => (
                <tr key={b.key}>
                  <td className="whitespace-nowrap">{b.label}</td>
                  <td className="num">
                    <Num value={b.soldQty} />
                  </td>
                  <td className="num">
                    <Money amount={b.soldRevenue} />
                  </td>
                  <td className="num">
                    <Unit value={b.avgSale} />
                  </td>
                  <td className="num">
                    <Num value={b.boughtQty} />
                  </td>
                  <td className="num">
                    <Money amount={b.boughtSpend} />
                  </td>
                  <td className="num">
                    <Unit value={b.avgBuy} />
                  </td>
                  <td className="num">
                    <Delta amount={b.cash} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        {item.market && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[color:var(--adm-border)] p-3 text-xs adm-faint">
            <Pill tone={over ? "warn" : undefined}>market</Pill>
            <span>
              VWAP <Unit value={item.market.vwap} />, cheapest buy <Unit value={item.market.bestBuy} />, best payout{" "}
              <Unit value={item.market.bestSell} />, day {item.market.day}. Blended buy and sell, a liquidity signal rather
              than a clean price.
            </span>
          </div>
        )}
      </Section>

      <RungTimeline rungs={rungs} />

      <Section
        title="Per sign"
        action={
          signs.observedAt ? (
            <Pill>signs read {formatAdminDate(signs.observedAt, "minute")}</Pill>
          ) : (
            <Pill tone="warn">no sign registry</Pill>
          )
        }
      >
        {attribution.signs.length === 0 ? (
          <AdminEmpty>No sign in the registry carries this item.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Sign</th>
                  <th className="num">Buy</th>
                  <th className="num">Sell</th>
                  <th className="num">Stock</th>
                  <th className="num">Fills</th>
                  <th className="num">Attributed</th>
                </tr>
              </thead>
              <tbody>
                {attribution.signs.map((sg) => (
                  <tr key={sg.shopId}>
                    <td className="whitespace-nowrap adm-dim">
                      {sg.world ?? "?"} {sg.x ?? "?"} {sg.y ?? "?"} {sg.z ?? "?"}
                    </td>
                    <td className="num">
                      <Unit value={sg.buyPrice} />
                    </td>
                    <td className="num">
                      <Unit value={sg.sellPrice} />
                    </td>
                    <td className="num adm-dim">{sg.currentStock ?? "-"}</td>
                    <td className="num adm-dim">{sg.fills || <span className="adm-faint">.</span>}</td>
                    <td className="num">
                      {sg.fills === 0 ? <span className="adm-faint">.</span> : <Delta amount={sg.attributed} />}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {/* The two ambiguity buckets are stated, never split. The Treasury feed
                    records a price and a quantity and never a shop id, so a fill whose
                    price matches several of our signs belongs to exactly one of them and
                    nothing here can say which. A pro-rata allocation would invent a
                    per-sign revenue figure nobody measured. */}
                <tr>
                  <th colSpan={4}>Matched several signs</th>
                  <th className="num adm-dim">{attribution.ambiguousFills || "0"}</th>
                  <th className="num">
                    {attribution.ambiguous === "0.00" ? (
                      <span className="adm-faint">0.00</span>
                    ) : (
                      <span className="adm-warn">
                        <Money amount={attribution.ambiguous} />
                      </span>
                    )}
                  </th>
                </tr>
                <tr>
                  <th colSpan={4}>Matched no posted rung</th>
                  <th className="num adm-dim">{attribution.unmatchedFills || "0"}</th>
                  <th className="num">
                    {attribution.unmatched === "0.00" ? (
                      <span className="adm-faint">0.00</span>
                    ) : (
                      <span className="adm-warn">
                        <Money amount={attribution.unmatched} />
                      </span>
                    )}
                  </th>
                </tr>
                <tr>
                  <th colSpan={5}>Total sign cash</th>
                  <th className="num">
                    <Money amount={attribution.total} />
                  </th>
                </tr>
              </tfoot>
            </table>
          </TableWrap>
        )}
        <div className="border-t border-[color:var(--adm-border)] p-3 text-xs adm-faint">
          Fills carry a price and a quantity, never a shop id, so a fill is attributed only where exactly one of our signs
          posts that rung. The other two rows are stated rather than allocated.
        </div>
      </Section>

      <Parties title="Who we bought from" rows={item.suppliers} column="Paid" amountOf={(r) => r.paid} />
      <Parties title="Who bought from us" rows={item.buyers} column="Received" amountOf={(r) => r.received} />
    </div>
  );
}

const SELL_KINDS = new Set(["SHOP_SALE", "LIQUIDATION"]);

/**
 * Every realized rung, as a horizontal span from first fill to last.
 *
 * This is the operating history of a price ladder in one object: a rung that ran for
 * three weeks and one that fired once on a single afternoon are the difference between
 * a standing price and a repricing. No quantile can show it, because 284 of 379 traded
 * items carry exactly one distinct unit price, so a p50 and a p90 over that set are the
 * same number wearing a distribution's clothes.
 */
function RungTimeline({ rungs }: { rungs: Rung[] }) {
  if (rungs.length === 0) {
    return (
      <Section title="Rungs">
        <AdminEmpty>No fill in this period carries a unit price.</AdminEmpty>
      </Section>
    );
  }

  const t0 = Math.min(...rungs.map((r) => r.firstAt.getTime()));
  const t1 = Math.max(...rungs.map((r) => r.lastAt.getTime()));
  const span = Math.max(1, t1 - t0);
  const maxUnits = Math.max(1, ...rungs.map((r) => r.units));

  return (
    <Section title="Rungs" action={<Pill>{rungs.length} realized</Pill>}>
      <div className="flex flex-col divide-y divide-[color:var(--adm-border)]">
        {rungs.map((r) => {
          const left = ((r.firstAt.getTime() - t0) / span) * 100;
          // A rung that fired on one instant has zero width and would draw as nothing,
          // so it gets a floor: a single fill is a real event, not an absent one.
          const width = Math.max(1.5, ((r.lastAt.getTime() - r.firstAt.getTime()) / span) * 100);
          const sell = SELL_KINDS.has(r.tradeKind);
          return (
            <div key={`${r.tradeKind}:${r.unitPrice}`} className="flex items-center gap-3 px-3 py-1.5">
              <div className="w-24 shrink-0 text-right text-xs tabular-nums">
                <Unit value={r.unitPrice} />
              </div>
              <div className="w-24 shrink-0 text-[0.62rem] adm-faint">{r.tradeKind}</div>
              <div className="relative h-4 min-w-0 flex-1">
                <div
                  className="absolute top-1/2 -translate-y-1/2 rounded-sm"
                  style={{
                    left: `${left.toFixed(3)}%`,
                    width: `${width.toFixed(3)}%`,
                    // Thickness carries units, so a ladder being walked reads as a band
                    // and a stray single fill reads as a hairline.
                    height: `${(2 + (r.units / maxUnits) * 10).toFixed(2)}px`,
                    background: sell ? "var(--adm-pos)" : "var(--adm-neg)",
                    opacity: 0.85,
                  }}
                  title={`${r.units} units over ${r.fills} fills, ${r.firstAt.toISOString().slice(0, 10)} to ${r.lastAt.toISOString().slice(0, 10)}`}
                />
              </div>
              <div className="w-20 shrink-0 text-right text-xs adm-dim">{r.units}u</div>
              <div className="w-28 shrink-0 text-right text-xs tabular-nums">
                <Delta amount={r.cash} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="border-t border-[color:var(--adm-border)] px-3 py-1.5 text-[0.62rem] adm-faint">
        {new Date(t0).toISOString().slice(0, 10)} to {new Date(t1).toISOString().slice(0, 10)}. Bar thickness is units, colour
        is the book. Realized rungs only: a posted rung that never filled is not here yet.
      </div>
    </Section>
  );
}
