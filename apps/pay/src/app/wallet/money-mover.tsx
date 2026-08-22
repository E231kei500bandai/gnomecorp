"use client";

import { useState, useTransition } from "react";
import { resolveRecipient, submitMoneyOp } from "@/lib/actions/wallet";
import { Money } from "@/components/ui";

type Kind = "withdraw" | "transfer_player" | "transfer_firm" | "cross_site";

export function MoneyMover({
  wallets,
  crossSiteEnabled = false,
  mcName = null,
}: {
  wallets: { site: string; label: string; balance: string }[];
  crossSiteEnabled?: boolean;
  mcName?: string | null;
}) {
  const [site, setSite] = useState(wallets[0]?.site ?? "");
  const [kind, setKind] = useState<Kind>("withdraw");
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [destSite, setDestSite] = useState("");
  const [ack, setAck] = useState(false);
  const [confirm, setConfirm] = useState<{ label: string; toUuid?: string; toFirm?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // One stable token per armed send: a double-click on "Confirm and send" reuses it,
  // so the server dedupes to a single money op instead of two racing the same balance.
  const [opToken, setOpToken] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const wallet = wallets.find((w) => w.site === site);
  const needsRecipient = kind === "transfer_player" || kind === "transfer_firm";
  const needsDestSite = kind === "cross_site";
  const destOptions = wallets.filter((w) => w.site !== site);
  const destLabel = destOptions.find((w) => w.site === destSite)?.label ?? "";
  const crossSiteShown = crossSiteEnabled && destOptions.length > 0;
  const cleanAmount = amount.replace(/,/g, "").trim();
  const walletBalance = Number((wallet?.balance ?? "0").replace(/,/g, ""));

  if (wallets.length === 0) {
    return <p className="text-sm text-[color:var(--gf-muted)]">You have no site wallets yet.</p>;
  }

  function onContinue() {
    setError(null);
    setDone(null);
    if (!site) return setError("Pick a wallet.");
    if (!/^\d+(\.\d{1,2})?$/.test(cleanAmount) || Number(cleanAmount) <= 0) return setError("Enter a valid amount.");
    if (Number(cleanAmount) > walletBalance) return setError(`That is more than your ${wallet?.label} balance.`);
    if (needsRecipient && !recipient.trim()) return setError("Enter who to send to.");
    if (needsRecipient && !ack) return setError("Confirm you understand this is final.");
    if (needsDestSite && !destSite) return setError("Pick a destination site.");
    setOpToken(crypto.randomUUID());
    start(async () => {
      if (kind === "withdraw") {
        setConfirm({ label: mcName ? `${mcName} (your linked Minecraft account)` : "your linked Minecraft account" });
        return;
      }
      if (kind === "cross_site") {
        setConfirm({ label: destLabel });
        return;
      }
      const r = await resolveRecipient(kind, recipient.trim());
      if (!r.ok) return setError(r.error);
      setConfirm({ label: r.label, toUuid: r.toUuid, toFirm: r.toFirm });
    });
  }

  function onConfirm() {
    if (!confirm) return;
    start(async () => {
      const r = await submitMoneyOp({
        site,
        kind,
        amount: cleanAmount,
        toUuid: confirm.toUuid,
        toFirm: confirm.toFirm,
        toLabel: confirm.label,
        toSite: kind === "cross_site" ? destSite : undefined,
        ack: kind === "withdraw" || kind === "cross_site" ? true : ack,
        clientToken: opToken ?? undefined,
      });
      if (!r.ok) {
        setError(r.error);
        setConfirm(null);
        setOpToken(null);
        return;
      }
      setDone(r.message);
      setConfirm(null);
      setOpToken(null);
      setAmount("");
      setRecipient("");
      setAck(false);
    });
  }

  return (
    <div className="gf-card flex flex-col gap-4 p-5">
      {done && (
        <p className="gf-badge gf-badge-primary w-full justify-start px-3 py-2 text-sm">{done}</p>
      )}
      {confirm ? (
        <div className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">Confirm</h3>
          <p className="text-sm">
            Send <Money amount={cleanAmount} className="font-semibold text-[color:var(--gf-text)]" /> from{" "}
            <span className="font-semibold text-[color:var(--gf-text)]">{wallet?.label}</span> to{" "}
            <span className="font-semibold text-[color:var(--gf-text)]">{confirm.label}</span>.
          </p>
          <p className="text-xs text-[color:var(--gf-muted)]">This moves real in-game currency and cannot be reversed.</p>
          {error && <p className="text-xs text-[color:var(--gf-danger)]">{error}</p>}
          <div className="flex gap-2">
            <button disabled={pending} onClick={onConfirm} className="gf-btn gf-btn-primary">
              {pending ? "Sending" : "Confirm and send"}
            </button>
            <button
              disabled={pending}
              onClick={() => {
                setConfirm(null);
                setError(null);
              }}
              className="gf-btn"
            >
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="gf-label">From wallet</span>
              <select value={site} onChange={(e) => setSite(e.target.value)} className="gf-input">
                {wallets.map((w) => (
                  <option key={w.site} value={w.site}>
                    {w.label} (${w.balance})
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="gf-label">Action</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} className="gf-input">
                <option value="withdraw">Withdraw to my account</option>
                <option value="transfer_player">Send to a player</option>
                <option value="transfer_firm">Send to a firm</option>
                {crossSiteShown && <option value="cross_site">Move to another site</option>}
              </select>
              {!crossSiteShown && (
                <span className="mt-1 block text-[10px] text-[color:var(--gf-muted)]">
                  {crossSiteEnabled ? "Link another site wallet to move between sites." : "Cross-site moves are paused."}
                </span>
              )}
            </label>
          </div>
          {needsDestSite && (
            <label className="block">
              <span className="gf-label">To site</span>
              <select value={destSite} onChange={(e) => setDestSite(e.target.value)} className="gf-input">
                <option value="">Choose a site</option>
                {destOptions.map((w) => (
                  <option key={w.site} value={w.site}>
                    {w.label}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-[10px] text-[color:var(--gf-muted)]">Moves your balance to your wallet on the other site.</span>
            </label>
          )}
          {needsRecipient && (
            <label className="block">
              <span className="gf-label">{kind === "transfer_player" ? "Player name" : "Firm name"}</span>
              <input
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                className="gf-input"
                placeholder={kind === "transfer_player" ? "GnomeWhisperer" : "GnomeCorp"}
              />
              <span className="mt-1 block text-[10px] text-[color:var(--gf-muted)]">
                We look up the name and show you the matched account before you send.
              </span>
            </label>
          )}
          <label className="block">
            <span className="gf-label">Amount</span>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[color:var(--gf-muted)]">$</span>
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                className="gf-input"
                style={{ paddingLeft: "1.75rem", paddingRight: "3.25rem" }}
                placeholder="10.00"
              />
              <button
                type="button"
                onClick={() => setAmount((wallet?.balance ?? "").replace(/,/g, ""))}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-[color:var(--gf-primary)]"
              >
                Max
              </button>
            </div>
          </label>
          {needsRecipient && (
            <label className="flex items-start gap-2 text-xs text-[color:var(--gf-muted)]">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-[color:var(--gf-primary)]" />
              I understand this sends real in-game currency and cannot be reversed.
            </label>
          )}
          {error && <p className="text-xs text-[color:var(--gf-danger)]">{error}</p>}
          <div>
            <button disabled={pending} onClick={onContinue} className="gf-btn gf-btn-primary">
              {pending ? "Checking" : "Continue"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
