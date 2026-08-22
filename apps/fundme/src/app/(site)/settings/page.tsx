import { requireUser } from "@/lib/auth";
import { getContributorProfile } from "@/lib/stats";
import { SettingsForm } from "@/components/forms/settings-form";

export const metadata = { title: "Settings · GnomeFundMe" };

export default async function SettingsPage() {
  const user = await requireUser();
  const profile = await getContributorProfile(user.id);

  return (
    <div className="max-w-2xl mx-auto px-4 py-8 space-y-6">
      <div>
        <h1 className="text-3xl font-extrabold">Settings</h1>
        <p className="text-[var(--gf-muted)] mt-1">
          Customize how you appear across GnomeFundMe. Name colors, effects, and badges unlock as you level up by
          contributing.
        </p>
      </div>
      <SettingsForm
        level={profile.level}
        previewName={profile.name}
        equipped={profile.equipped}
        earnedBadgeIds={profile.badges.map((b) => b.id)}
        hideFromLeaderboard={profile.hideFromLeaderboard}
        profile={{ bio: profile.bio ?? "" }}
      />
    </div>
  );
}
