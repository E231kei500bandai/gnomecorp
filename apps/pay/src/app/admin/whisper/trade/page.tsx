import Link from "next/link";
import { requireArea } from "@/lib/auth";
import { whisperPageWindow } from "@/lib/whisper/window";
import { formatAdminDate } from "@/lib/admin-format";
import { getTradeData, getWhisperStatus, type TradeDesk } from "@/lib/whisper/queries";
import { getMirroredSigns } from "@/lib/whisper/shops";
import { WhisperTabs, PeriodPicker, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Kpi, KpiGrid, Pill, Money, Delta, Num, FlowBars, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Trade · GnomeWhisper" };
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  SHOP_SALE: "shop sale",
  SHOP_INTAKE: "shop intake",
  PROCUREMENT: "procurement",
  LIQUIDATION: "liquidation",
};

/** Per-unit prices carry 4 decimals and are not money amounts, so they use Num
 *  rather than Money: grouped and mono, but without a currency mark that would
 *  imply they are a total. */
function Unit({ value }: { value: string | null }) {
  return value === null ? <span className="adm-faint">-</span> : <Num value={value} />;
}

function Desk({ desk, period }: { desk: TradeDesk; period: string }) {
  return (
    <div className="flex flex-col gap-3">
      <Section title={desk.label} bare>
        <KpiGrid cols={3}>
          <Kpi label="Sold" value={<Money amount={desk.totals.soldRevenue} />} />
          <Kpi label="Bought" value={<Money amount={desk.totals.boughtSpend} />} />
          <Kpi
            label="Cash"
            value={<Delta amount={desk.totals.cash} />}
            tone={desk.totals.cash.startsWith("-") ? "neg" : "pos"}
          />
        </KpiGrid>
      </Section>

      <div className="adm-card p-3">
        <FlowBars
          height={104}
          upLabel="Sold"
          downLabel="Bought"
          data={desk.days.map((d) => ({ label: d.day, up: d.sold, down: d.bought }))}
        />
      </div>

      <Section>
        {desk.items.length === 0 ? (
          <AdminEmpty>No trades in this window.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Sold qty</th>
                  <th className="num">Sold</th>
                  <th className="num">Avg sale</th>
                  <th className="num">Bought qty</th>
                  <th className="num">Bought</th>
                  <th className="num">Avg buy</th>
                  <th className="num">Market VWAP</th>
                  <th className="num">Market best buy</th>
                  <th className="num">Cash</th>
                </tr>
              </thead>
              <tbody>
                {desk.items.map((i) => (
                  <tr key={i.itemName}>
                    <td className="whitespace-nowrap">
                      {/* encodeURIComponent, never interpolation: 144 of 362 item
                          names carry a literal '#', which truncates a raw href. */}
                      <Link href={`/admin/whisper/trade/${encodeURIComponent(i.itemName)}?period=${period}`} prefetch={false}>
                        {i.itemName}
                      </Link>
                    </td>
                    <td className="num">
                      <Num value={i.soldQty} />
                    </td>
                    <td className="num">
                      <Money amount={i.soldRevenue} />
                    </td>
                    <td className="num">
                      <Unit value={i.avgSalePrice} />
                    </td>
                    <td className="num">
                      <Num value={i.boughtQty} />
                    </td>
                    <td className="num">
                      <Money amount={i.boughtSpend} />
                    </td>
                    <td className="num">
                      <Unit value={i.avgBuyPrice} />
                    </td>
                    <td className="num">
                      <Unit value={i.marketVwap} />
                    </td>
                    <td className="num">
                      <Unit value={i.marketBestBuy} />
                    </td>
                    <td className="num">
                      <Delta amount={i.cash} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}

export default async function WhisperTradePage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  await requireArea("whisper");
  const { window: w, months } = await whisperPageWindow(await searchParams);
  // Read from the mirror, not from a live call. This page used to make a 4-second
  // blocking outbound request on every render, so a GnomeStats hiccup deleted the
  // section rather than showing the last thing we knew.
  const [trade, signs, status] = await Promise.all([getTradeData(w), getMirroredSigns(), getWhisperStatus()]);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="trade" period={w.period.key} />
        <div className="flex items-center gap-2">
          <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
          <PeriodPicker basePath="/admin/whisper/trade" active={w.period.key} months={months} />
        </div>
      </div>

      {trade.desks.map((d) => (
        <Desk key={d.key} desk={d} period={encodeURIComponent(w.period.key)} />
      ))}

      {trade.unparsed.rows > 0 && (
        <div className="adm-card p-3 text-sm adm-warn">
          {trade.unparsed.rows} ChestShop postings (<Money amount={trade.unparsed.gross} /> gross) have an unrecognised memo,
          so their side is unknown and they are in neither table above.
        </div>
      )}

      <Section
        title="Our signs"
        action={
          signs.observedAt ? (
            <Pill>read {formatAdminDate(signs.observedAt, "minute")}</Pill>
          ) : (
            <Pill tone="warn">not mirrored yet</Pill>
          )
        }
      >
        {signs.rows.length > 0 ? (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Owner</th>
                  <th>Item</th>
                  <th className="num">Buy</th>
                  <th className="num">Sell</th>
                  <th className="num">Batch</th>
                  <th className="num">Stock</th>
                  <th>Stock as of</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {signs.rows.map((s) => (
                  <tr key={s.shopId}>
                    <td className="whitespace-nowrap">{s.ownerName ?? "-"}</td>
                    <td className="whitespace-nowrap">{s.itemName ?? s.itemKey ?? "-"}</td>
                    <td className="num">
                      <Unit value={s.buyPrice} />
                    </td>
                    <td className="num">
                      <Unit value={s.sellPrice} />
                    </td>
                    <td className="num">
                      <Num value={s.batchQty ?? 0} />
                    </td>
                    <td className="num">
                      {s.currentStock === null ? <span className="adm-faint">-</span> : <Num value={s.currentStock} />}
                    </td>
                    {/* Upstream's OWN clock, not ours. The gap between them runs to
                        hours, so dating a stock figure by our read would misplace every
                        movement. */}
                    <td className="adm-dim whitespace-nowrap">
                      {s.stockAt ? formatAdminDate(s.stockAt, "minute") : <span className="adm-faint">unknown</span>}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        <Pill tone={s.active ? "pos" : undefined}>{s.active ? "active" : "delisted"}</Pill>
                        {s.flags.map((f) => (
                          <Pill key={f} tone="warn">
                            {f}
                          </Pill>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <AdminEmpty>
            The sign registry has not been mirrored yet. The worker writes it every five minutes once the GnomeStats link is
            configured.
          </AdminEmpty>
        )}
      </Section>

      <Section title="Recent trades">
        {trade.recent.length === 0 ? (
          <AdminEmpty>No trades yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Account</th>
                  <th>Side</th>
                  <th>Item</th>
                  <th className="num">Qty</th>
                  <th className="num">Unit</th>
                  <th className="num">Amount</th>
                  <th>Counterparty</th>
                </tr>
              </thead>
              <tbody>
                {trade.recent.map((r, i) => (
                  <tr key={i}>
                    <td className="adm-dim whitespace-nowrap">{formatAdminDate(r.settledAt, "minute")}</td>
                    <td className="whitespace-nowrap">{r.account}</td>
                    <td className="whitespace-nowrap">
                      <Pill tone={r.cls === "TRADE_SALE" ? "pos" : "neg"}>
                        {r.tradeKind ? KIND_LABEL[r.tradeKind] : r.cls === "TRADE_SALE" ? "sale" : "buy"}
                      </Pill>
                    </td>
                    <td className="whitespace-nowrap">{r.itemName ?? "-"}</td>
                    <td className="num">{r.qty === null ? <span className="adm-faint">-</span> : <Num value={r.qty} />}</td>
                    <td className="num">
                      <Unit value={r.unitPrice} />
                    </td>
                    <td className="num">
                      <Delta amount={r.amount} />
                    </td>
                    <td className="whitespace-nowrap">{r.counterparty ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}
