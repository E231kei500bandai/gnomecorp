"use client";

import { useActionState, useState } from "react";
import { clsx } from "clsx";
import { updateProfileAction, type ProfileState } from "@/lib/actions/profile";
import { NAME_COLORS, NAME_EFFECTS, colorClass, effectClass } from "@/lib/cosmetics";
import { BADGES } from "@/lib/badges";
import { AuthorName, StarfallLayer } from "@/components/author-name";
import { SubmitButton } from "@/components/submit-button";
import { Field } from "@/components/forms/field";
import { Emoji } from "@/components/emoji";

const initial: ProfileState = {};

export function SettingsForm({
  level,
  previewName,
  equipped,
  earnedBadgeIds,
  hideFromLeaderboard,
  hideAiSlop,
  stretchyAvatars,
  profile,
}: {
  level: number;
  previewName: string;
  equipped: { nameColor: string | null; nameEffect: string | null; featuredBadge: string | null };
  earnedBadgeIds: string[];
  hideFromLeaderboard: boolean;
  hideAiSlop: boolean;
  stretchyAvatars: boolean;
  profile: { displayName: string; bio: string; handle: string };
}) {
  const [state, action] = useActionState(updateProfileAction, initial);
  const [color, setColor] = useState(equipped.nameColor ?? "default");
  const [effect, setEffect] = useState(equipped.nameEffect ?? "none");
  const [badge, setBadge] = useState(equipped.featuredBadge ?? "");
  const [name, setName] = useState(profile.displayName);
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
          <AuthorName
            name={name.trim() || previewName}
            cosmetics={{
              level,
              color: color === "default" ? null : color,
              effect: effect === "none" ? null : effect,
              featuredBadgeId: badge || null,
            }}
            showLevel
          />
        </div>
      </div>

      <div className="space-y-4">
        <Field label="Display name" hint="Shown wherever your name appears. Leave blank to use your Minecraft name.">
          <input name="displayName" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} className="gf-input" placeholder={previewName} autoComplete="off" />
        </Field>
        <Field label="Bio (optional)" hint="A short line about you, shown on your supporter profile.">
          <textarea name="bio" defaultValue={profile.bio} maxLength={280} rows={2} className="gf-input" />
        </Field>
        <Field
          label="Handle (optional)"
          hint="Your public author URL becomes gnomestack.com/u/your-handle. 3-20 lowercase letters, numbers, or hyphens."
        >
          <div className="relative max-w-xs">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--gf-muted)]">@</span>
            <input
              name="handle"
              defaultValue={profile.handle}
              maxLength={20}
              className="gf-input pl-8!"
              placeholder="your-handle"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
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
          <p className="text-sm text-[var(--gf-muted)]">Earn badges by supporting and publishing, and they&apos;ll appear here to feature.</p>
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
                <span aria-hidden><Emoji e={b.icon} /></span> {b.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" name="hideFromLeaderboard" defaultChecked={hideFromLeaderboard} />
        Hide me from the public leaderboard
      </label>

      <label className="flex items-center gap-2 text-sm cursor-pointer">
        <input type="checkbox" name="hideAiSlop" defaultChecked={hideAiSlop} />
        Hide posts and publications flagged as AI slop
      </label>

      <label className="flex items-start gap-2 text-sm cursor-pointer">
        <input type="checkbox" name="stretchyAvatars" defaultChecked={stretchyAvatars} className="mt-1" />
        <span>
          Stretch comment avatars to fill each comment
          <span className="block text-xs text-[var(--gf-faint)]">
            The original look: taller comments get taller avatars. Only changes what you see.
          </span>
        </span>
      </label>

      <div className="flex items-center gap-4 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Saving" disabled={lockedSelection}>
          Save changes
        </SubmitButton>
        {lockedSelection && <p className="text-[var(--gf-muted)] text-sm">Preview only. Selected cosmetics unlock as you level up.</p>}
        {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
        {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm font-medium">{state.message}</p>}
      </div>
    </form>
  );
}
