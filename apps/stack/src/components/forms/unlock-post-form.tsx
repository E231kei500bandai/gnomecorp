"use client";

import Link from "next/link";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { unlockPostAction, type PurchaseState } from "@/lib/actions/purchase";
import { formatMoney } from "@/lib/money";
import { walletHref } from "@/lib/wallet-link";
import { pingStatus } from "@/lib/status-store";
import { SubmitButton } from "@/components/submit-button";

const initial: PurchaseState = {};

/** One-off "unlock this post forever" purchase. */
export function UnlockPostForm({
  postId,
  price,
  balance,
  walletFrom,
}: {
  postId: string;
  price: string;
  balance: string;
  /** Where to send the buyer back after a wallet top-up (the post's path). */
  walletFrom?: string;
}) {
  const [state, action] = useActionState(unlockPostAction, initial);
  const router = useRouter();

  useEffect(() => {
    if (state.ok) {
      pingStatus(); // header balance reflects the spend immediately
      router.refresh();
    }
  }, [state, router]);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="postId" value={postId} />
      <SubmitButton variant="gold" className="w-full!" pendingLabel="Unlocking">
        Unlock this post · ${formatMoney(price)}
      </SubmitButton>
      <div className="flex items-center justify-between text-xs text-[var(--gf-muted)]">
        <span>
          Wallet: <span className="tabular-nums">${formatMoney(balance)}</span>
        </span>
        <Link href={walletHref(walletFrom, price)} className="gf-link">
          Add funds
        </Link>
      </div>
      {state.error && (
        <p className="text-[var(--gf-danger)] text-sm">
          {state.error}{" "}
          {state.needsFunds && (
            <Link href={walletHref(walletFrom, price)} className="gf-link">
              Go to wallet →
            </Link>
          )}
        </p>
      )}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}
