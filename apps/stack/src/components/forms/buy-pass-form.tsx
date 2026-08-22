"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { buyPassAction, type PurchaseState } from "@/lib/actions/purchase";
import { formatMoney } from "@/lib/money";
import { walletHref } from "@/lib/wallet-link";
import { pingStatus } from "@/lib/status-store";
import { SubmitButton } from "@/components/submit-button";
import type { PassOptionView } from "@/lib/publications";

const initial: PurchaseState = {};

/**
 * Buy a prepaid access pass (a fixed window, no auto-renew). Reader picks one of
 * the publication's pass options; the server charges the wallet once.
 */
export function BuyPassForm({
  passes,
  balance,
  walletFrom,
}: {
  passes: PassOptionView[];
  balance: string;
  /** Where to send the buyer back after a wallet top-up. */
  walletFrom?: string;
}) {
  const [state, action] = useActionState(buyPassAction, initial);
  const [passOptionId, setPassOptionId] = useState<string>(passes[0]?.id ?? "");
  const router = useRouter();

  useEffect(() => {
    if (state.ok) {
      pingStatus(); // header balance reflects the spend immediately
      router.refresh();
    }
  }, [state, router]);

  const selected = passes.find((p) => p.id === passOptionId) ?? null;
  if (passes.length === 0) return null;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="passOptionId" value={passOptionId} />

      <div className="space-y-2">
        {passes.map((p) => {
          const active = p.id === passOptionId;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setPassOptionId(p.id)}
              className={`block w-full text-left gf-inset p-3 transition ${active ? "ring-2 ring-[var(--gf-primary)]" : ""}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{p.name}</span>
                <span className="font-bold text-[var(--gf-text)] tabular-nums">${formatMoney(p.price)}</span>
              </div>
              <p className="text-sm text-[var(--gf-muted)] mt-0.5">
                {p.durationDays} day{p.durationDays === 1 ? "" : "s"} of full access
              </p>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between text-xs text-[var(--gf-muted)]">
        <span>
          Wallet: <span className="tabular-nums">${formatMoney(balance)}</span>
        </span>
        <Link href={walletHref(walletFrom, selected?.price ?? null)} className="gf-link">
          Add funds
        </Link>
      </div>

      <SubmitButton variant="primary" className="w-full!" pendingLabel="Purchasing">
        {selected ? `Buy pass · $${formatMoney(selected.price)}` : "Buy pass"}
      </SubmitButton>

      {state.error && (
        <p className="text-[var(--gf-danger)] text-sm">
          {state.error}{" "}
          {state.needsFunds && (
            <Link href={walletHref(walletFrom, selected?.price ?? null)} className="gf-link">
              Go to wallet →
            </Link>
          )}
        </p>
      )}
      {state.ok && state.message && <p className="text-[var(--gf-primary-dark)] text-sm">{state.message}</p>}
    </form>
  );
}
