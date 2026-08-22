import { requireArea } from "@/lib/auth";
import { can } from "@/lib/rbac";
import { prisma } from "@/lib/db";
import { env, ALL_SITES } from "@/lib/env";
import { SETTING_KEYS } from "@/lib/settings";
import { SITE_LABEL } from "@/lib/sites/labels";
import { formatAdminDate } from "@/lib/admin-format";
import { Section, Pill, AdminEmpty, TableWrap, Num } from "@/components/admin/ui";
import { SettingToggleForm, QuarantineReplayForm, QuarantineResolveForm, RunReconcileForm } from "./forms";

export const metadata = { title: "Ops · GnomeBeacon" };
export const dynamic = "force-dynamic";

const MIN = 60_000;
const HOUR = 60 * MIN;

// Expected cadences mirror src/worker/poller.ts; a job is tinted stale past 3 runs.
const JOB_CADENCE_MS: Record<string, number> = {
  ingestDeposits: 1 * MIN,
  flushSpend: 5 * MIN,
  transitionCampaigns: 5 * MIN,
  fraudMonitor: 15 * MIN,
  dispatchPayouts: 1 * HOUR,
  dispatchAdWithdrawals: 1 * MIN,
  expireLinkChallenges: 5 * MIN,
  recheckLandings: 6 * HOUR,
  inventoryHealth: 24 * HOUR,
  pruneDecisions: 24 * HOUR,
  reconcileMoneyOps: 2 * MIN,
  reconcileAds: 1 * HOUR,
  reconcileAdmins: 5 * MIN,
};

const SETTING_META: Record<string, { label: string; pausedMeans: string }> = {
  ads_serving_paused: { label: "Ad serving", pausedMeans: "unit route serves house tile / no fill, no decisions minted" },
  ads_money_out_paused: { label: "Money out", pausedMeans: "publisher payouts and ad withdrawals stay queued" },
  cross_site_paused: { label: "Cross-site transfers", pausedMeans: "new transfers refused; reconcile of existing ops continues" },
};

function ago(ms: number): string {
  const mins = Math.floor(ms / MIN);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ${mins % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function summarize(v: unknown, max = 140): string {
  if (v == null) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max) + "..." : s;
}

export default async function AdminOpsPage() {
  const user = await requireArea("ops");
  const canSettings = can(user.role, "settings", "write");
  const canOps = can(user.role, "ops", "write");

  const [jobs, settingRows, quarantine] = await Promise.all([
    prisma.jobRun.findMany({ orderBy: { name: "asc" } }),
    prisma.appSetting.findMany({ where: { key: { in: [...SETTING_KEYS] } } }),
    prisma.adIngestQuarantine.findMany({ where: { resolvedAt: null }, orderBy: { createdAt: "asc" } }),
  ]);
  const settings = new Map(settingRows.map((r) => [r.key, r]));
  const now = Date.now();

  const depositAcct = env.adsDepositAccountId();
  const isolationOk = depositAcct > 0 && depositAcct !== env.firmAccountId();
  const adsTokenSet = env.adsDcapiToken() !== "";
  const webhookSet = (process.env.ADS_DISCORD_WEBHOOK ?? "").trim() !== "";
  const crossSiteEnabled = (process.env.CROSS_SITE_ENABLED ?? "").trim().toLowerCase() === "true";

  return (
    <div className="flex flex-col gap-6">
      <Section title="Worker jobs" action={canOps ? <RunReconcileForm /> : undefined}>
        {jobs.length === 0 ? (
          <AdminEmpty>No job runs yet.</AdminEmpty>
        ) : (
          <TableWrap>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Last start</th>
                  <th>Last finish</th>
                  <th>Ago</th>
                  <th>Status</th>
                  <th className="num">Runs</th>
                  <th>Last result</th>
                  <th>Last error</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => {
                  const cadence = JOB_CADENCE_MS[j.name];
                  const staleAfter = cadence ? Math.max(3 * cadence, 5 * MIN) : 3 * 24 * HOUR;
                  const finishedAgo = j.lastFinishedAt ? now - j.lastFinishedAt.getTime() : null;
                  const stale = finishedAgo === null || finishedAgo > staleAfter;
                  return (
                    <tr key={j.name}>
                      <td className="adm-num whitespace-nowrap">{j.name}</td>
                      <td className="adm-num adm-dim whitespace-nowrap">{formatAdminDate(j.lastStartedAt, "datetime")}</td>
                      <td className="adm-num adm-dim whitespace-nowrap">
                        {j.lastFinishedAt ? formatAdminDate(j.lastFinishedAt, "datetime") : "-"}
                      </td>
                      <td className={`adm-num whitespace-nowrap ${stale ? "adm-warn" : "adm-dim"}`}>
                        {finishedAgo === null ? "never finished" : ago(finishedAgo)}
                      </td>
                      <td>
                        {stale ? <Pill tone="warn">stale</Pill> : j.ok ? <Pill tone="pos">ok</Pill> : <Pill tone="neg">failed</Pill>}
                      </td>
                      <td className="num">
                        <Num value={j.runs} />
                      </td>
                      <td className="adm-faint adm-num max-w-[18rem] truncate text-[0.7rem]" title={summarize(j.lastResult, 1000)}>
                        {summarize(j.lastResult)}
                      </td>
                      <td className="adm-neg adm-num max-w-[18rem] truncate text-[0.7rem]" title={j.lastError ?? ""}>
                        {j.lastError ?? ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>

      <Section title="Kill switches" bare>
        <div className="flex flex-col gap-2">
          {SETTING_KEYS.map((key) => {
            const row = settings.get(key);
            const paused = row?.value === "true";
            const meta = SETTING_META[key];
            return (
              <div key={key} className="adm-card flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[color:var(--adm-text)]">{meta.label}</span>
                    <Pill tone={paused ? "neg" : "pos"}>{paused ? "paused" : "running"}</Pill>
                  </div>
                  <span className="text-[0.66rem] adm-faint">
                    <span className="adm-num">{key}</span>
                    {row ? ` · set ${formatAdminDate(row.updatedAt, "minute")}` : " · unset"}
                    {` · paused: ${meta.pausedMeans}`}
                  </span>
                </div>
                {canSettings && <SettingToggleForm settingKey={key} paused={paused} />}
              </div>
            );
          })}
        </div>
      </Section>

      <Section title="Ingest quarantine" bare>
        {quarantine.length === 0 ? (
          <div className="adm-card">
            <AdminEmpty>Nothing quarantined.</AdminEmpty>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-xs adm-dim">
              Un-appliable Treasury postings parked so the ingest cursor could advance. Replay re-runs the posting
              through ingest; resolving records that it was handled manually without replaying.
            </p>
            {quarantine.map((q) => (
              <div key={q.id} className="adm-card flex flex-col gap-2 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="adm-num text-sm">posting {q.postingId}</span>
                  <span className="adm-num text-xs adm-dim">{formatAdminDate(q.createdAt, "datetime")}</span>
                </div>
                <div className="text-xs adm-neg">{q.error}</div>
                <details>
                  <summary className="cursor-pointer text-xs adm-link">payload</summary>
                  <pre className="mt-1 overflow-x-auto rounded border border-[color:var(--adm-border)] p-2 text-[0.66rem] adm-dim">
                    {JSON.stringify(q.payload, null, 2)}
                  </pre>
                </details>
                {canOps && (
                  <div className="flex flex-wrap items-center gap-3">
                    <QuarantineReplayForm id={q.id} />
                    <QuarantineResolveForm id={q.id} />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Config">
        <TableWrap>
          <table className="adm-table">
            <tbody>
              <tr>
                <td>Ads master flag</td>
                <td className="adm-num">ADS_ENABLED</td>
                <td>{env.adsEnabled() ? <Pill tone="pos">on</Pill> : <Pill tone="warn">off</Pill>}</td>
              </tr>
              <tr>
                <td>Ad deposit account</td>
                <td className="adm-num">ADS_DEPOSIT_ACCOUNT_ID</td>
                <td>
                  {depositAcct > 0 ? (
                    <span className="flex items-center gap-2">
                      <span className="adm-num">{depositAcct}</span>
                      {isolationOk ? <Pill tone="pos">isolated</Pill> : <Pill tone="neg">same as firm account</Pill>}
                    </span>
                  ) : (
                    <Pill tone="warn">unset (ingest + payouts off)</Pill>
                  )}
                </td>
              </tr>
              <tr>
                <td>GnomeBeacon Treasury token</td>
                <td className="adm-num">ADS_DCAPI_TOKEN</td>
                <td>{adsTokenSet ? <Pill tone="pos">set</Pill> : <Pill tone="warn">missing</Pill>}</td>
              </tr>
              <tr>
                <td>Discord alerts</td>
                <td className="adm-num">ADS_DISCORD_WEBHOOK</td>
                <td>{webhookSet ? <Pill tone="pos">set</Pill> : <Pill tone="warn">missing</Pill>}</td>
              </tr>
              <tr>
                <td>Cross-site transfers</td>
                <td className="adm-num">CROSS_SITE_ENABLED</td>
                <td>{crossSiteEnabled ? <Pill tone="pos">on</Pill> : <Pill tone="warn">off</Pill>}</td>
              </tr>
              {ALL_SITES.map((site) => (
                <tr key={site}>
                  <td>{SITE_LABEL[site]} ops API</td>
                  <td className="adm-num">
                    {site}_BASE_URL + {site}_SERVICE_TOKEN
                  </td>
                  <td>{env.siteConfig(site) ? <Pill tone="pos">wired</Pill> : <Pill tone="warn">not wired</Pill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Section>
    </div>
  );
}
