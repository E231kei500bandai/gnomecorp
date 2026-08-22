import { requireArea } from "@/lib/auth";
import { whisperPageWindow } from "@/lib/whisper/window";
import { formatAdminDate } from "@/lib/admin-format";
import { getRecurring, getWhisperStatus } from "@/lib/whisper/queries";
import { WhisperTabs, Freshness } from "@/components/admin/whisper-tabs";
import { Section, Pill, StatusPill, Money, Num, TableWrap, AdminEmpty } from "@/components/admin/ui";

export const metadata = { title: "Recurring · GnomeWhisper" };
export const dynamic = "force-dynamic";

// Detection runs over the full history, so this page has no period of its own and
// shows no picker. It still resolves the selected period, or every tab link out of
// here would drop it.
export default async function WhisperRecurringPage({ searchParams }: { searchParams: Promise<{ period?: string; from?: string; to?: string }> }) {
  await requireArea("whisper");
  const { window: w } = await whisperPageWindow(await searchParams);
  const [rows, status] = await Promise.all([getRecurring(), getWhisperStatus()]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <WhisperTabs active="recurring" period={w.period.key} />
        <Freshness enabled={status.enabled} freshAt={status.freshAt} stale={status.stale} />
      </div>

      <Section title="Detected regular payments">
        {rows.length === 0 ? (
          <AdminEmpty>No recurring series detected.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Series</th>
                  <th>Dir</th>
                  <th className="num">Amount</th>
                  <th className="num">Every</th>
                  <th className="num">Seen</th>
                  <th>Last</th>
                  <th>Next expected</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap">{r.accountLabel}</td>
                    <td className="max-w-[16rem] truncate" title={r.counterparty}>
                      {r.counterparty}
                    </td>
                    <td>
                      <Pill tone={r.direction === "IN" ? "pos" : "neg"}>{r.direction.toLowerCase()}</Pill>
                    </td>
                    <td className="num">
                      <Money amount={r.medianAmount} />
                    </td>
                    <td className="num adm-num">{r.periodDays.toString()}d</td>
                    <td className="num">
                      <Num value={r.occurrences} />
                    </td>
                    <td className="adm-dim whitespace-nowrap">{formatAdminDate(r.lastSeen, "date")}</td>
                    <td className="adm-num whitespace-nowrap">{formatAdminDate(r.nextExpected, "date")}</td>
                    <td>
                      <StatusPill status={r.status} />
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
