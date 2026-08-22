"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { subscribeAction, type PurchaseState } from "@/lib/actions/purchase";
import { formatMoney } from "@/lib/money";
import { walletHref } from "@/lib/wallet-link";
import { pingStatus } from "@/lib/status-store";
import { SubmitButton } from "@/components/submit-button";
import type { TierView } from "@/lib/publications";

const initial: PurchaseState = {};

type Interval = "MONTHLY" | "WEEKLY";

/**
 * Subscribe / change-tier form. Reader picks a tier and a billing interval; the
 * server charges the first period from the wallet. Tiers arrive ascending by
 * level. `currentTierLevel`/`currentInterval` (if subscribed) mark the active
 * plan and shape the change-plan labels (upgrade now vs switch at renewal).
 *
 * On a TIER-gated post's paywall, `minTierLevel` marks which tiers actually
 * unlock that post; non-qualifying tiers stay purchasable (they are real
 * publication plans) but are labeled, and buying one warns first.
 */
export function SubscribeForm({
  tiers,
  balance,
  currentTierLevel = null,
  currentInterval = null,
  minTierLevel = null,
  walletFrom,
}: {
  tiers: TierView[];
  balance: string;
  currentTierLevel?: number | null;
  currentInterval?: Interval | null;
  minTierLevel?: number | null;
  /** Where to send the buyer back after a wallet top-up. */
  walletFrom?: string;
}) {
  const [state, action] = useActionState(subscribeAction, initial);
  const router = useRouter();

  const qualifies = (t: TierView) => minTierLevel == null || t.level >= minTierLevel;

  // Default to a tier that unlocks the post being read (when there is one), at an
  // interval that tier actually offers; prefer monthly.
  const candidates = tiers.filter(qualifies);
  const defaultTier =
    candidates.find((t) => t.monthlyPrice != null) ??
    candidates[0] ??
    tiers.find((t) => t.monthlyPrice != null) ??
    tiers[0];
  const [tierId, setTierId] = useState<string>(defaultTier?.id ?? "");
  const [interval, setInterval] = useState<Interval>(
    defaultTier && defaultTier.monthlyPrice == null && defaultTier.weeklyPrice != null ? "WEEKLY" : "MONTHLY",
  );

  useEffect(() => {
    if (state.ok) {
      pingStatus(); // header balance reflects the spend immediately
      router.refresh();
    }
  }, [state, router]);

  const selected = tiers.find((t) => t.id === tierId) ?? null;
  const price =
    selected && (interval === "WEEKLY" ? selected.weeklyPrice : selected.monthlyPrice);
  // If the chosen interval isn't offered by the selected tier, fall back for display.
  const offersInterval = !!price;
  const intervalLabel = interval === "WEEKLY" ? "wk" : "mo";

  // Change-plan shape, when already subscribed: same plan / upgrade-now / switch-at-renewal.
  const isCurrentPlan =
    currentTierLevel != null &&
    selected != null &&
    selected.level === currentTierLevel &&
    (currentInterval == null || interval === currentInterval);
  const isUpgrade =
    currentTierLevel != null &&
    selected != null &&
    selected.level > currentTierLevel &&
    currentInterval != null &&
    interval === currentInterval;
  const isScheduledSwitch = currentTierLevel != null && selected != null && !isCurrentPlan && !isUpgrade;

  if (tiers.length === 0) return null;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="tierId" value={tierId} />
      <input type="hidden" name="interval" value={interval} />

      <div className="inline-flex rounded-full border border-[var(--gf-border-2)] p-0.5 text-sm">
        <IntervalTab label="Monthly" active={interval === "MONTHLY"} onClick={() => setInterval("MONTHLY")} />
        <IntervalTab label="Weekly" active={interval === "WEEKLY"} onClick={() => setInterval("WEEKLY")} />
      </div>

      <div className="space-y-2">
        {tiers.map((t) => {
          const active = t.id === tierId;
          const isCurrent = currentTierLevel != null && t.level === currentTierLevel;
          const unlocks = qualifies(t);
          const tierPrice = interval === "WEEKLY" ? t.weeklyPrice : t.monthlyPrice;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTierId(t.id)}
              aria-pressed={active}
              className={`block w-full text-left gf-inset p-3 transition ${active ? "ring-2 ring-[var(--gf-primary)]" : ""} ${!unlocks ? "opacity-70" : ""}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-2 flex-wrap">
                  {t.name}
                  {isCurrent && <span className="gf-badge gf-badge-primary">Current</span>}
                  {minTierLevel != null &&
                    (unlocks ? (
                      <span className="gf-badge gf-badge-primary">Unlocks this post</span>
                    ) : (
                      <span className="gf-badge">Doesn&apos;t unlock this post</span>
                    ))}
                </span>
                <span className="font-bold text-[var(--gf-text)] tabular-nums">
                  {tierPrice ? (
                    <>
                      ${formatMoney(tierPrice)}
                      <span className="font-normal text-[var(--gf-muted)] text-sm">
                        /{interval === "WEEKLY" ? "wk" : "mo"}
                      </span>
                    </>
                  ) : (
                    <span className="text-sm font-normal text-[var(--gf-faint)]">
                      no {interval === "WEEKLY" ? "weekly" : "monthly"} option
                    </span>
                  )}
                </span>
              </div>
              {t.description && <p className="text-sm text-[var(--gf-muted)] mt-1">{t.description}</p>}
              {t.benefits && (
                <p className="text-xs text-[var(--gf-faint)] mt-1 whitespace-pre-wrap">{t.benefits}</p>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between text-xs text-[var(--gf-muted)]">
        <span>
          Wallet: <span className="tabular-nums">${formatMoney(balance)}</span>
        </span>
        <Link href={walletHref(walletFrom, price || null)} className="gf-link">
          Add funds
        </Link>
      </div>

      {minTierLevel != null && selected && !qualifies(selected) && (
        <p className="text-sm text-[var(--gf-danger)]">
          {selected.name} doesn&apos;t unlock the post you&apos;re reading.
        </p>
      )}
      {isScheduledSwitch && (
        <p className="text-xs text-[var(--gf-muted)]">
          Applies at your next renewal; you keep your current plan and price until then.
        </p>
      )}

      <SubmitButton
        variant="primary"
        className="w-full!"
        pendingLabel={currentTierLevel != null ? "Updating" : "Subscribing"}
        disabled={!offersInterval || isCurrentPlan}
      >
        {isCurrentPlan
          ? "This is your current plan"
          : price
            ? isUpgrade
              ? `Upgrade now · $${formatMoney(price)}/${intervalLabel} (prorated)`
              : isScheduledSwitch
                ? `Switch at next renewal · $${formatMoney(price)}/${intervalLabel}`
                : `Subscribe · $${formatMoney(price)}/${intervalLabel}`
            : "Subscribe"}
      </SubmitButton>

      {state.error && (
        <p className="text-[var(--gf-danger)] text-sm">
          {state.error}{" "}
          {state.needsFunds && (
            <Link href={walletHref(walletFrom, price || null)} className="gf-link">
              Go to wallet →
            </Link>
          )}
        </p>
      )}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}

function IntervalTab({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full px-3 py-1 font-medium transition ${
        active ? "bg-[var(--gf-primary)] text-white" : "text-[var(--gf-muted)] hover:text-[var(--gf-text)]"
      }`}
    >
      {label}
    </button>
  );
}
