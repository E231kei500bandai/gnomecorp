import Link from "next/link";
import { formatAdminDate } from "@/lib/admin-format";
import type { Arrival, Ribbon, SavedView } from "@/lib/whisper/desk";
import type { FindingRow } from "@/lib/whisper/findings";
import { Section, Pill, Money, Delta, Num, TableWrap, AdminEmpty } from "@/components/admin/ui";
import { markSeen, deleteView } from "@/app/admin/whisper/actions";

/**
 * The Desk.
 *
 * Four bands, in the order a reader needs them: what is held, whether it is proven,
 * whether the feeds behind it are running, and what has arrived since they last looked.
 * A state scroll reads identically whether or not anything happened, which is what
 * trains its reader to skim it.
 */

/** Above the fold: money weight ranked, with every integrity finding regardless of
 *  weight. Seven rows, because an eighth is a list and a list gets scrolled past. */
const FOLD = 7;

export function Ribbon({ ribbon }: { ribbon: Ribbon }) {
  const staleFresh = ribbon.fresh.filter((f) => f.at === null || Date.now() - f.at.getTime() > 6 * 3_600_000);
  return (
    <div className="adm-card flex flex-col divide-y divide-[color:var(--adm-border)] text-xs">
      <Band label="HELD">
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {ribbon.held.map((h) => (
            <span key={h.label} className="whitespace-nowrap">
              <span className="adm-faint">{h.label}</span>{" "}
              {h.amount === null ? <span className="adm-faint">unknown</span> : <Money amount={h.amount} />}
              {h.note && <span className="ml-1 text-[0.62rem] adm-faint">({h.note})</span>}
            </span>
          ))}
        </div>
        {/* No total. Firm cash is largely money the estate holds for other people, and
            one net-worth figure across these lines would count it as the owner's. */}
        <div className="mt-0.5 text-[0.62rem] adm-faint">
          Stated per set of books. Not summed: most firm cash is money held for other people.
        </div>
      </Band>

      <Band label="PROVEN">
        <span>
          <Num value={ribbon.proven.observed} /> of <Num value={ribbon.proven.total} /> account-days independently observed
          {" · "}
          drift <Money amount={ribbon.proven.drift} />
          {ribbon.proven.lastObservation && (
            <span className="adm-faint"> · last observation {formatAdminDate(ribbon.proven.lastObservation, "minute")}</span>
          )}
        </span>
        <div className="mt-0.5 text-[0.62rem] adm-faint">
          The rest are DERIVED: rolled forward through the same sum they would be checked against, so they can only agree with
          themselves.
        </div>
      </Band>

      <Band label="FRESH" tone={staleFresh.length > 0 ? "warn" : undefined}>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {ribbon.fresh.map((f) => (
            <span key={f.source} className="whitespace-nowrap">
              <span className="adm-faint">{f.source}</span>{" "}
              {f.at ? (
                formatAdminDate(f.at, "minute")
              ) : (
                <span className="adm-neg">never</span>
              )}
              {f.detail && <span className="ml-1 text-[0.62rem] adm-faint">{f.detail}</span>}
            </span>
          ))}
        </div>
      </Band>

      <Band label="SINCE">
        {ribbon.since.seenAt === null ? (
          <span className="adm-faint">
            Nothing marked seen yet, so there is no since to compute. The button below sets the mark.
          </span>
        ) : (
          <span>
            {formatAdminDate(ribbon.since.seenAt, "minute")} · <Num value={ribbon.since.postings} /> postings ·{" "}
            <Num value={ribbon.since.sessions} /> sessions · net <Delta amount={ribbon.since.net} /> · largest{" "}
            <Money amount={ribbon.since.largest} />
          </span>
        )}
        <form action={markSeen} className="mt-1">
          <button type="submit" className="adm-btn">
            Mark seen
          </button>
          {/* Explicit, never on render. Link prefetches in production, so advancing the
              mark on a render would empty this panel for a page nobody opened. */}
          <span className="ml-2 text-[0.62rem] adm-faint">
            Reading this page does not advance the mark, so a reload shows the same delta.
          </span>
        </form>
      </Band>
    </div>
  );
}

function Band({ label, tone, children }: { label: string; tone?: "warn"; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 px-3 py-2">
      <div className={`w-16 shrink-0 text-[0.62rem] uppercase tracking-wide ${tone === "warn" ? "adm-warn" : "adm-faint"}`}>
        {label}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const SEVERITY_TONE = { INTEGRITY: "neg", DECISION: "warn", COMMERCE: undefined } as const;

export function FindingsFold({ open, backlog }: { open: FindingRow[]; backlog: number }) {
  // The fold: money weight ranked, with every integrity finding pulled above it
  // regardless of size. A broken tie of 0.01 matters; a dormant 40.00 does not.
  const ranked = [...open].sort((a, b) => {
    const ia = a.severity === "INTEGRITY" ? 1 : 0;
    const ib = b.severity === "INTEGRITY" ? 1 : 0;
    return ib - ia || Math.abs(Number(b.weight)) - Math.abs(Number(a.weight));
  });
  const shown = ranked.slice(0, FOLD);

  return (
    <Section
      title="Needs deciding"
      action={
        <Link href="/admin/whisper/findings" className="adm-btn">
          {open.length > FOLD ? `${open.length - FOLD} more · ` : ""}
          {backlog} in the backlog
        </Link>
      }
    >
      {shown.length === 0 ? (
        <AdminEmpty>
          Nothing open. Standing questions sit in the backlog until their evidence moves, which is where they belong.
        </AdminEmpty>
      ) : (
        <TableWrap>
          <table className="adm-table">
            <tbody>
              {shown.map((f) => (
                <tr key={f.id}>
                  <td className="w-6">
                    <Pill tone={SEVERITY_TONE[f.severity]}>{f.severity === "INTEGRITY" ? "!" : "."}</Pill>
                  </td>
                  <td className="max-w-[16rem] truncate">
                    <Link href="/admin/whisper/findings" className="adm-link">
                      {f.subjectKey}
                    </Link>
                    <div className="text-[0.62rem] adm-faint">{f.kind}</div>
                  </td>
                  <td className="max-w-[34rem] text-xs adm-dim">
                    {Object.entries(f.evidence)
                      .filter(([, v]) => v !== null && v !== "")
                      .slice(0, 4)
                      .map(([k, v]) => `${k} ${Array.isArray(v) ? v.slice(0, 3).join(", ") : String(v)}`)
                      .join(" · ")}
                    <div className="text-[0.62rem] adm-faint">{f.question}</div>
                  </td>
                  <td className="num whitespace-nowrap">
                    {f.weight === "0.00" ? <span className="adm-faint">.</span> : <Money amount={f.weight} />}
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

/** Arrivals at session grain: consecutive trades of one item with one party are the
 *  visit they were, not four separate events. */
export function Arrivals({ rows }: { rows: Arrival[] }) {
  if (rows.length === 0) return null;
  return (
    <Section title="Arrived since you last looked" action={<Pill>{rows.length} sessions</Pill>}>
      <TableWrap>
        <table className="adm-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Account</th>
              <th>Who</th>
              <th>What</th>
              <th className="num">Qty</th>
              <th className="num">Fills</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap adm-dim">{r.firstAt.toISOString().slice(5, 16).replace("T", " ")}</td>
                <td className="whitespace-nowrap">{r.accountLabel}</td>
                <td className="max-w-[14rem] truncate">{r.counterparty ?? <span className="adm-faint">-</span>}</td>
                <td className="max-w-[14rem] truncate">
                  {r.itemName ?? <span className="adm-faint">{r.cls}</span>}
                  {r.tradeKind && <span className="ml-1 text-[0.62rem] adm-faint">{r.tradeKind}</span>}
                </td>
                <td className="num adm-dim">{r.qty ?? ""}</td>
                <td className="num adm-dim">{r.fills}</td>
                <td className="num">
                  <Delta amount={r.amount} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </Section>
  );
}

/** Saved questions. Clicking restores the exact URL, which is what makes a question
 *  standing rather than something the reader rebuilds each time. */
export function StandingQuestions({ views }: { views: SavedView[] }) {
  if (views.length === 0) return null;
  return (
    <Section title="Standing questions">
      <div className="flex flex-wrap gap-2 p-3">
        {views.map((v) => (
          <span key={v.id} className="flex items-center gap-1">
            <Link href={v.href} className="adm-btn">
              {v.name}
            </Link>
            <form action={deleteView}>
              <input type="hidden" name="id" value={v.id} />
              <button type="submit" className="adm-btn" title="forget this question">
                x
              </button>
            </form>
          </span>
        ))}
      </div>
    </Section>
  );
}
