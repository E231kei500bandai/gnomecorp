import Link from "next/link";
import { clsx } from "clsx";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getSupporterProfile } from "@/lib/stats";
import { BADGES } from "@/lib/badges";
import { SettingsForm } from "@/components/forms/settings-form";
import { ThemeControl } from "@/components/theme-control";
import { PageShell } from "@/components/page-shell";
import { PageHeader } from "@/components/page-header";
import { ReaderWebhookForm } from "@/components/forms/reader-webhook-form";
import { UnlinkMinecraftForm, DeleteAccountForm } from "@/components/forms/account-forms";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await requireUser();
  const [profile, account] = await Promise.all([
    getSupporterProfile(user.id),
    prisma.user.findUnique({
      where: { id: user.id },
      select: { name: true, discordId: true, discordWebhookUrl: true, minecraftLink: { select: { playerName: true, status: true } } },
    }),
  ]);
  const mcLinked = account?.minecraftLink?.status === "ACTIVE";

  return (
    <PageShell width="reading" className="space-y-6">
      <PageHeader
        title="Settings"
        subtitle="Name colors, effects, and badges unlock as you level up by supporting writers and publishing your own work."
      />
      <div className="gf-card p-5 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="font-bold text-lg">Theme</h2>
          <p className="text-sm text-[var(--gf-muted)]">Per device. System follows your OS setting.</p>
        </div>
        <ThemeControl />
      </div>

      <SettingsForm
        level={profile.level}
        previewName={profile.name}
        equipped={profile.equipped}
        earnedBadgeIds={profile.badges.map((b) => b.id)}
        hideFromLeaderboard={profile.hideFromLeaderboard}
        hideAiSlop={user.hideAiSlop}
        stretchyAvatars={user.stretchyAvatars}
        profile={{ displayName: profile.displayName ?? "", bio: profile.bio ?? "", handle: profile.handle ?? "" }}
      />

      {/* Reader-side Discord delivery: the publication webhooks announce to the
          CREATOR's channel; this one announces to the reader's own. */}
      <div className="gf-card p-5 space-y-3">
        <div>
          <h2 className="font-bold text-lg">Discord delivery</h2>
          <p className="text-sm text-[var(--gf-muted)]">
            New posts from publications you subscribe to or follow are announced to a Discord channel of yours.
          </p>
        </div>
        <ReaderWebhookForm webhookUrl={account?.discordWebhookUrl ?? null} />
      </div>

      {/* The full badge wall lives here with the other cosmetics (the library
          keeps a one-line count linking back). */}
      <BadgeWall earnedIds={profile.badges.map((b) => b.id)} />

      {/* Account facts + lifecycle: nothing about the account itself rendered
          anywhere before, and there was no way to unlink or leave. */}
      <div className="gf-card p-5 space-y-4">
        <h2 className="font-bold text-lg">Account</h2>
        <div className="grid sm:grid-cols-2 gap-3 text-sm">
          <div className="gf-inset p-3">
            <div className="gf-label">Discord</div>
            <div className="font-semibold">{account?.name ?? "Connected"}</div>
            <p className="text-xs text-[var(--gf-faint)] mt-0.5">How you sign in.</p>
          </div>
          <div className="gf-inset p-3 space-y-1.5">
            <div className="gf-label">Minecraft</div>
            {mcLinked ? (
              <>
                <div className="font-semibold">{account!.minecraftLink!.playerName}</div>
                <p className="text-xs text-[var(--gf-faint)]">Where deposits come from and withdrawals go.</p>
                <UnlinkMinecraftForm playerName={account!.minecraftLink!.playerName} />
              </>
            ) : (
              <p className="text-xs text-[var(--gf-muted)]">
                Not linked.{" "}
                <Link href="/link" className="gf-link">
                  Link an account →
                </Link>
              </p>
            )}
          </div>
        </div>
        <div className="border-t border-[var(--gf-border)] pt-4 space-y-2">
          <h3 className="font-semibold text-[var(--gf-danger)]">Delete account</h3>
          <p className="text-sm text-[var(--gf-muted)]">
            Clears your name, handle, bio, Discord connection, and reader lists, and signs you out everywhere.
            Published posts and comments stay, unattributed. Money records are kept (the ledger can&apos;t have
            holes) but carry no personal data. Withdraw your wallet and hand off any publications first.
          </p>
          <DeleteAccountForm />
        </div>
      </div>
    </PageShell>
  );
}

function BadgeWall({ earnedIds }: { earnedIds: string[] }) {
  const earned = new Set(earnedIds);
  return (
    <div className="gf-card p-5">
      <div className="flex items-center justify-between mb-3">
        <h2 className="font-bold text-lg">Badges</h2>
        <span className="text-sm text-[var(--gf-muted)]">
          {earnedIds.length} / {BADGES.length}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {BADGES.map((b) => (
          <span
            key={b.id}
            title={b.description}
            className={clsx("gf-inset px-3 py-1.5 text-sm flex items-center gap-1", earned.has(b.id) ? "" : "opacity-40")}
          >
            <span aria-hidden>{b.icon}</span> {b.name}
          </span>
        ))}
      </div>
    </div>
  );
}
