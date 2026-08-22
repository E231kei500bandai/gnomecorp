import Link from "next/link";
import { SubscribeForm } from "@/components/forms/subscribe-form";
import { BuyPassForm } from "@/components/forms/buy-pass-form";
import { UnlockPostForm } from "@/components/forms/unlock-post-form";
import { formatMoney } from "@/lib/money";
import { Emoji } from "@/components/emoji";
import type { TierView, PassOptionView } from "@/lib/publications";

/**
 * The locked-post CTA shown in place of (below the teaser of) a paywalled post.
 * Surfaces every purchase path the publication offers for this post: subscribe
 * to a tier, buy a time pass, or unlock just this post. Signed-out readers get a
 * sign-in prompt instead of the forms.
 */
export function Paywall({
  authed,
  postId,
  path,
  pubTitle,
  balance,
  tiers,
  passes,
  canSubscribe,
  canBuyPass,
  unlockPrice,
  currentTierLevel = null,
  currentInterval = null,
  minTierLevel = null,
}: {
  authed: boolean;
  postId: string;
  /** The post's public path, so sign-in can return the reader here. */
  path: string;
  pubTitle: string;
  balance: string;
  tiers: TierView[];
  passes: PassOptionView[];
  canSubscribe: boolean;
  canBuyPass: boolean;
  unlockPrice: string | null;
  currentTierLevel?: number | null;
  currentInterval?: "MONTHLY" | "WEEKLY" | null;
  /** For TIER posts: the minimum tier level that unlocks THIS post (null otherwise). */
  minTierLevel?: number | null;
}) {
  const showSubscribe = canSubscribe && tiers.length > 0;
  const showPass = canBuyPass && passes.length > 0;
  const showUnlock = unlockPrice != null;

  // Tiers that actually unlock this post (all of them unless the post is tier-gated).
  const qualifying = minTierLevel == null ? tiers : tiers.filter((t) => t.level >= minTierLevel);
  const lowestQualifying = qualifying[0] ?? null;

  // Don't headline a subscription when none is on offer for this post.
  const subscriptionOnOffer = showSubscribe && qualifying.length > 0;

  return (
    <div className="gf-card p-6 sm:p-8 space-y-6 relative -mt-12 z-10">
      <div className="text-center space-y-1.5">
        <div className="text-3xl" aria-hidden>
          <Emoji e="🔒" />
        </div>
        <h2 className="gf-serif text-2xl font-bold">{subscriptionOnOffer ? "Keep reading with a subscription" : "Unlock this post"}</h2>
        <p className="text-[var(--gf-muted)] text-sm max-w-md mx-auto">
          This post is for paid readers of {pubTitle}.
          {minTierLevel != null && lowestQualifying ? ` It needs the ${lowestQualifying.name} tier or higher (a pass or unlock works too).` : ""}{" "}
          {authed ? "" : "Sign in to subscribe or unlock it."}
        </p>
      </div>

      {!authed ? (
        <div className="text-center space-y-4">
          <SignedOutPrices
            tiers={qualifying}
            passes={showPass ? passes : []}
            unlockPrice={showUnlock ? unlockPrice : null}
            showSubscribe={showSubscribe}
          />
          <Link href={`/signin?from=${encodeURIComponent(path)}`} className="gf-btn gf-btn-primary">
            Sign in to read
          </Link>
        </div>
      ) : !showSubscribe && !showPass && !showUnlock ? (
        <p className="text-center text-sm text-[var(--gf-muted)]">
          This post isn&apos;t purchasable right now.
        </p>
      ) : (
        <div className="space-y-6 max-w-lg mx-auto">
          {showSubscribe && qualifying.length === 0 && !showPass && !showUnlock ? (
            <p className="text-center text-sm text-[var(--gf-muted)]">
              No subscription tier includes this post yet.
            </p>
          ) : showSubscribe && qualifying.length === 0 ? (
            <p className="text-center text-sm text-[var(--gf-muted)]">
              No subscription tier includes this post yet.
            </p>
          ) : (
            showSubscribe && (
              <Section title="Subscribe">
                <SubscribeForm
                  tiers={tiers}
                  balance={balance}
                  currentTierLevel={currentTierLevel}
                  currentInterval={currentInterval}
                  minTierLevel={minTierLevel}
                  walletFrom={path}
                />
              </Section>
            )
          )}

          {showPass && (
            <Section title="Buy a pass" divided={showSubscribe}>
              <BuyPassForm passes={passes} balance={balance} walletFrom={path} />
            </Section>
          )}

          {showUnlock && (
            <Section title="Just this post" divided={showSubscribe || showPass}>
              <UnlockPostForm postId={postId} price={unlockPrice} balance={balance} walletFrom={path} />
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

/** What it costs, shown BEFORE sign-in: the offer shouldn't hide behind OAuth. */
function SignedOutPrices({
  tiers,
  passes,
  unlockPrice,
  showSubscribe,
}: {
  tiers: TierView[];
  passes: PassOptionView[];
  unlockPrice: string | null;
  showSubscribe: boolean;
}) {
  const cheapestMonthly = tiers.reduce<string | null>(
    (min, t) => (t.monthlyPrice != null && (min == null || Number(t.monthlyPrice) < Number(min)) ? t.monthlyPrice : min),
    null,
  );
  const cheapestWeekly = tiers.reduce<string | null>(
    (min, t) => (t.weeklyPrice != null && (min == null || Number(t.weeklyPrice) < Number(min)) ? t.weeklyPrice : min),
    null,
  );
  const cheapestPass = passes.reduce<PassOptionView | null>(
    (min, p) => (min == null || Number(p.price) < Number(min.price) ? p : min),
    null,
  );

  const lines: string[] = [];
  if (showSubscribe && cheapestMonthly) lines.push(`Subscriptions from $${formatMoney(cheapestMonthly)}/mo`);
  else if (showSubscribe && cheapestWeekly) lines.push(`Subscriptions from $${formatMoney(cheapestWeekly)}/wk`);
  if (cheapestPass) lines.push(`Passes from $${formatMoney(cheapestPass.price)} for ${cheapestPass.durationDays} days`);
  if (unlockPrice != null) lines.push(`Just this post: $${formatMoney(unlockPrice)}`);
  if (lines.length === 0) return null;

  return (
    <ul className="text-sm text-[var(--gf-muted)] space-y-0.5">
      {lines.map((l) => (
        <li key={l} className="tabular-nums">
          {l}
        </li>
      ))}
    </ul>
  );
}

function Section({
  title,
  children,
  divided = false,
}: {
  title: string;
  children: React.ReactNode;
  divided?: boolean;
}) {
  return (
    <section className={divided ? "border-t border-[var(--gf-border)] pt-6" : ""}>
      <h3 className="gf-label mb-2">{title}</h3>
      {children}
    </section>
  );
}
