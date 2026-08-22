"use client";

import { useState, useActionState } from "react";
import { addTierAction, updateTierAction, deleteTierAction, type PublicationFormState } from "@/lib/actions/publications";
import { formatMoney } from "@/lib/money";
import { SubmitButton } from "@/components/submit-button";
import { PriceInput } from "@/components/forms/price-input";
import type { TierView } from "@/lib/publications";

const initial: PublicationFormState = {};

/** Subscription-tier manager: existing tiers (inline edit + delete) plus an add form. */
export function TierForm({ publicationId, tiers }: { publicationId: string; tiers: TierView[] }) {
  const [state, action] = useActionState(addTierAction, initial);
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      {tiers.length > 0 && (
        <ul className="space-y-2">
          {tiers.map((t) =>
            editingId === t.id ? (
              <li key={t.id} className="gf-inset p-2.5">
                <EditTierRow tier={t} onDone={() => setEditingId(null)} />
              </li>
            ) : (
              <li key={t.id} className="gf-inset p-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold flex items-center gap-2 flex-wrap">
                    <span>{t.name}</span>
                    <span className="text-[var(--gf-primary-dark)] tabular-nums">
                      {t.monthlyPrice ? `$${formatMoney(t.monthlyPrice)}/mo` : ""}
                      {t.monthlyPrice && t.weeklyPrice ? " · " : ""}
                      {t.weeklyPrice ? `$${formatMoney(t.weeklyPrice)}/wk` : ""}
                    </span>
                    <span className="gf-badge text-[10px]">level {t.level}</span>
                  </div>
                  <p className="text-xs text-[var(--gf-muted)] truncate">{t.description}</p>
                  {t.benefits && <p className="text-xs text-[var(--gf-faint)] truncate">{t.benefits}</p>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => setEditingId(t.id)} className="gf-link text-xs">
                    Edit
                  </button>
                  <DeleteTierButton tierId={t.id} />
                </div>
              </li>
            ),
          )}
        </ul>
      )}

      <form action={action} className="gf-card p-3 space-y-2">
        <input type="hidden" name="publicationId" value={publicationId} />
        <div className="grid sm:grid-cols-2 gap-2">
          <input name="name" required minLength={2} maxLength={80} placeholder="Tier name (e.g. Supporter)" className="gf-input" autoComplete="off" />
          <input name="level" inputMode="numeric" placeholder="Access level (0 = base)" className="gf-input" autoComplete="off" />
        </div>
        <textarea name="description" required minLength={2} rows={2} maxLength={2000} placeholder="What this tier gets the reader" className="gf-input" />
        <div className="grid sm:grid-cols-2 gap-2">
          <PriceInput name="monthlyPrice" placeholder="Monthly price" />
          <PriceInput name="weeklyPrice" placeholder="Weekly price" />
        </div>
        <textarea name="benefits" rows={2} maxLength={2000} placeholder="Perks, one per line (optional)" className="gf-input" />
        <div className="flex items-center gap-3 flex-wrap">
          <SubmitButton variant="primary" pendingLabel="Adding">
            Add tier
          </SubmitButton>
          <span className="text-xs text-[var(--gf-faint)]">Set a monthly price, a weekly price, or both.</span>
        </div>
        {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
        {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
      </form>
    </div>
  );
}

/** Inline editor for one tier. Existing subscribers keep their locked price. */
function EditTierRow({ tier, onDone }: { tier: TierView; onDone: () => void }) {
  const [state, action] = useActionState(updateTierAction, initial);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="tierId" value={tier.id} />
      <div className="grid sm:grid-cols-2 gap-2">
        <input name="name" required minLength={2} maxLength={80} defaultValue={tier.name} className="gf-input" autoComplete="off" />
        <input name="level" inputMode="numeric" defaultValue={tier.level} placeholder="Access level (0 = base)" className="gf-input" autoComplete="off" />
      </div>
      <textarea name="description" required minLength={2} rows={2} maxLength={2000} defaultValue={tier.description} className="gf-input" />
      <div className="grid sm:grid-cols-2 gap-2">
        <PriceInput name="monthlyPrice" placeholder="Monthly price" defaultValue={tier.monthlyPrice ?? ""} />
        <PriceInput name="weeklyPrice" placeholder="Weekly price" defaultValue={tier.weeklyPrice ?? ""} />
      </div>
      <textarea name="benefits" rows={2} maxLength={2000} defaultValue={tier.benefits ?? ""} placeholder="Perks, one per line (optional)" className="gf-input" />
      <div className="flex items-center gap-3 flex-wrap">
        <SubmitButton variant="primary" pendingLabel="Saving">
          Save tier
        </SubmitButton>
        <button type="button" onClick={onDone} className="gf-link text-sm">
          Done
        </button>
        <span className="text-xs text-[var(--gf-faint)]">Price changes apply to new subscribers; current ones keep their price.</span>
      </div>
      {state.error && <p className="text-[var(--gf-danger)] text-sm">{state.error}</p>}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}

function DeleteTierButton({ tierId }: { tierId: string }) {
  return (
    <form action={deleteTierAction}>
      <input type="hidden" name="tierId" value={tierId} />
      <SubmitButton
        variant="plain"
        className="text-xs! px-2! py-1!"
        confirm="Remove this tier? If it has active subscribers it is deactivated instead (they keep access and their price); otherwise it is deleted."
      >
        Remove
      </SubmitButton>
    </form>
  );
}
