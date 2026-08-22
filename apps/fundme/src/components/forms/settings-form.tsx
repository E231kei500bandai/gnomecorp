"use client";

import { useActionState, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { updateProfileAction, type ProfileState } from "@/lib/actions/profile";
import { NAME_COLORS, NAME_EFFECTS, colorClass, effectClass } from "@/lib/cosmetics";
import { BADGES } from "@/lib/badges";
import { ContributorName, StarfallLayer } from "@/components/contributor-name";
import { SubmitButton } from "@/components/submit-button";

const initial: ProfileState = {};

export function SettingsForm({
  level,
  previewName,
  equipped,
  earnedBadgeIds,
  hideFromLeaderboard,
  profile,
}: {
  level: number;
  previewName: string;
  equipped: { nameColor: string | null; nameEffect: string | null; featuredBadge: string | null };
  earnedBadgeIds: string[];
  hideFromLeaderboard: boolean;
  profile: { bio: string };
}) {
  const [state, action] = useActionState(updateProfileAction, initial);
  const [color, setColor] = useState(equipped.nameColor ?? "default");
  const [effect, setEffect] = useState(equipped.nameEffect ?? "none");
  const [badge, setBadge] = useState(equipped.featuredBadge ?? "");
  const earned = new Set(earnedBadgeIds);
  const colorUnlock = NAME_COLORS.find((c) => c.id === color)?.unlockLevel ?? 1;
  const effectUnlock = NAME_EFFECTS.find((e) => e.id === effect)?.unlockLevel ?? 1;
  const lockedSelection = level < colorUnlock || level < effectUnlock;

  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="nameColor" value={color} />
      <input type="hidden" name="nameEffect" value={effect} />
      <input type="hidden" name="featuredBadge" value={badge} />

      <div className="gf-card p-5">
        <div className="gf-label">Preview</div>
        <div className="text-lg mt-1">
          <ContributorName
            name={previewName}
            level={level}
            color={color === "default" ? null : color}
            effect={effect === "none" ? null : effect}
            featuredBadgeId={badge || null}
            showLevel
          />
        </div>
      </div>

      <div className="space-y-4">
        <Field label="Name" hint="Your name across GnomeFundMe is your linked Minecraft username and can't be changed here.">
          <input value={previewName} disabled className="gf-input opacity-60" />
        </Field>
        <Field label="Bio (optional)" hint="A short line about you, shown on your giving page.">
          <textarea name="bio" defaultValue={profile.bio} maxLength={280} rows={2} className="gf-input" />
        </Field>
      </div>

      <div>
        <div className="gf-label mb-2">
          Name color <span className="text-[var(--gf-faint)] font-normal">· click any to preview, unlock by leveling up</span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
          {NAME_COLORS.map((c) => {
            const locked = level < c.unlockLevel;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setColor(c.id)}
                className={clsx(
                  "gf-inset p-2 text-sm font-bold flex items-center justify-between gap-1",
                  color === c.id ? "ring-2 ring-[var(--gf-primary)]" : "",
                  locked ? "opacity-60" : "",
                )}
              >
                <span className={colorClass(c.id === "default" ? null : c.id)}>{c.name}</span>
                {locked && <span className="text-[10px] font-semibold text-[var(--gf-faint)]">Lv {c.unlockLevel}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="gf-label mb-2">
          Name effect <span className="text-[var(--gf-faint)] font-normal">· click any to preview</span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
          {NAME_EFFECTS.map((e) => {
            const locked = level < e.unlockLevel;
            return (
              <button
                key={e.id}
                type="button"
                onClick={() => setEffect(e.id)}
                className={clsx(
                  "gf-inset p-2 text-sm font-bold flex flex-col items-center gap-0.5 relative overflow-hidden",
                  effect === e.id ? "ring-2 ring-[var(--gf-primary)]" : "",
                  locked ? "opacity-60" : "",
                )}
              >
                <span
                  data-text={e.name}
                  className={clsx(colorClass(color === "default" ? null : color), e.id === "none" ? "" : effectClass(e.id))}
                >
                  {e.name}
                  {e.id === "glint" && <StarfallLayer />}
                </span>
                {locked && <span className="text-[10px] font-semibold text-[var(--gf-faint)]">Lv {e.unlockLevel}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="gf-label mb-2">Featured badge</div>
        {earnedBadgeIds.length === 0 ? (
          <p className="text-sm text-[var(--gf-muted)]">Earn badges by contributing and they&apos;ll appear here to feature.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setBadge("")}
              className={clsx("gf-inset px-3 py-1.5 text-sm", badge === "" ? "ring-2 ring-[var(--gf-primary)]" : "")}
            >
              None
            </button>
            {BADGES.filter((b) => earned.has(b.id)).map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setBadge(b.id)}
                title={b.description}
                className={clsx("gf-inset px-3 py-1.5 text-sm flex items-center gap-1", badge === b.id ? "ring-2 ring-[var(--gf-primary)]" : "")}
              >
                <span aria-hidden>{b.icon}</span> {b.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" name="hideFromLeaderboard" defaultChecked={hideFromLeaderboard} />
        Hide me from the public leaderboard
      </label>

      <div className="flex items-center gap-4 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Saving..." disabled={lockedSelection}>
          Save changes
        </SubmitButton>
        {lockedSelection && <p className="text-[var(--gf-muted)] text-sm">Preview only. Selected cosmetics unlock as you level up.</p>}
        {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
        {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm font-medium">{state.message}</p>}
      </div>
    </form>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="gf-label">{label}</label>
      {children}
      {hint && <p className="text-xs text-[var(--gf-faint)] mt-1">{hint}</p>}
    </div>
  );
}
