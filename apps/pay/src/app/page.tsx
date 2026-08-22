import Link from "next/link";
import { getCurrentUser, signIn } from "@/lib/auth";
import { getUnifiedBalancesForUser } from "@/lib/identity";
import { refreshBalancesAction } from "@/lib/actions/balances";
import { PageShell, PageHeader, Card, EmptyState, Money } from "@/components/ui";

const SITE_LABEL: Record<string, string> = {
  FUNDME: "GnomeFundMe",
  STACK: "GnomeStack",
};

export default async function Home() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <PageShell width="reading">
        <div className="flex flex-1 flex-col items-center justify-center gap-6 py-16 text-center">
          <h1 className="gf-display text-3xl">GnomePay</h1>
          <p className="max-w-sm text-sm text-[color:var(--gf-muted)]">
            One identity and one balance across the GnomeCorp sites.
          </p>
          <form
            action={async () => {
              "use server";
              await signIn("discord", { redirectTo: "/" });
            }}
          >
            <button type="submit" className="gf-btn gf-btn-primary">
              Sign in with Discord
            </button>
          </form>
        </div>
      </PageShell>
    );
  }

  const data = await getUnifiedBalancesForUser(user.id);
  const anyStale = data.sites.some((s) => s.stale);
  const noWallets = data.sites.length === 0 && !data.hasBeaconAccount;

  return (
    <PageShell width="office">
      <PageHeader
        title="Wallets"
        action={
          <form action={refreshBalancesAction}>
            <button type="submit" className="gf-btn gf-btn-sm">
              Refresh
            </button>
          </form>
        }
      />

      {noWallets ? (
        <EmptyState
          title="No wallets linked yet"
          hint="Link a Minecraft account to see your balances and move your money."
          action={
            <Link href="/link" className="gf-btn gf-btn-primary">
              Link a Minecraft account
            </Link>
          }
        />
      ) : (
        <Card className="p-0">
          <table className="w-full text-sm">
            <tbody>
              {data.sites.map((s) => (
                <tr key={s.site} className="border-b border-[color:var(--gf-border)] last:border-0">
                  <td className="px-4 py-2.5">{SITE_LABEL[s.site] ?? s.site}</td>
                  <td className="px-4 py-2.5 text-right">
                    <Money amount={s.balance} />
                    {s.stale && (
                      <span className="ml-2 text-xs text-[color:var(--gf-muted)]">
                        stale{s.balanceUpdatedAt ? ` · ${relativeTime(s.balanceUpdatedAt)}` : ""}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {data.hasBeaconAccount && (
                <tr className="border-b border-[color:var(--gf-border)] last:border-0">
                  <td className="px-4 py-2.5">GnomeBeacon</td>
                  <td className="px-4 py-2.5 text-right">
                    <Money amount={data.beaconCredit} />
                    {Number(data.beaconLocked) > 0 && (
                      <span className="ml-2 text-xs text-[color:var(--gf-muted)]">
                        available, +<Money amount={data.beaconLocked} className="text-xs" /> in campaigns
                      </span>
                    )}
                  </td>
                </tr>
              )}
              <tr className="bg-[color:var(--gf-surface-2)] font-medium">
                <td className="px-4 py-2.5">Total</td>
                <td className="px-4 py-2.5 text-right">
                  <Money amount={data.total} />
                </td>
              </tr>
            </tbody>
          </table>
        </Card>
      )}

      {anyStale && (
        <p className="text-xs text-[color:var(--gf-muted)]">
          Some balances did not refresh just now and show the last known value.
        </p>
      )}
    </PageShell>
  );
}

function relativeTime(d: Date): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
