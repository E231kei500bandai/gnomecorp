"use client";

import { useState, useTransition } from "react";
import { clsx } from "clsx";
import { previewFirmWithdrawal, firmWithdrawAction, type FirmWithdrawPreview, type FirmWithdrawActionResult } from "@/lib/actions/admin/treasury";
import { McHead } from "@/components/mc-head";
import { group } from "@/lib/money";

interface Withdrawable {
  fee: string;
  operating: string;
  max: string;
}

export function FirmWithdrawForm({ info }: { info: Withdrawable }) {
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<FirmWithdrawPreview | null>(null);
  const [result, setResult] = useState<FirmWithdrawActionResult | null>(null);
  const [pending, start] = useTransition();

  function doPreview() {
    setResult(null);
    setPreview(null);
    start(async () => setPreview(await previewFirmWithdrawal(recipient, amount)));
  }

  function doConfirm() {
    start(async () => {
      const r = await firmWithdrawAction(recipient, amount);
      setResult(r);
      setPreview(null);
      if (r.ok) {
        setRecipient("");
        setAmount("");
      }
    });
  }

  const confirming = preview?.ok === true;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2 text-xs">
        <KV k="Fee revenue" v={info.fee} />
        <KV k="Operating capital" v={info.operating} />
        <KV k="Max withdrawable" v={info.max} strong />
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex-1 flex flex-col gap-1">
          <span className="adm-kpi-label">Recipient (MC name or UUID)</span>
          <input
            value={recipient}
            onChange={(e) => {
              setRecipient(e.target.value);
              setPreview(null);
            }}
            placeholder="Notch or a full UUID"
            autoComplete="off"
            disabled={pending}
            className="adm-input"
          />
        </label>
        <label className="sm:w-40 flex flex-col gap-1">
          <span className="adm-kpi-label">Amount</span>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setPreview(null);
            }}
            placeholder="0.00"
            autoComplete="off"
            disabled={pending}
            className="adm-input adm-num"
          />
        </label>
        {!confirming && (
          <button type="button" onClick={doPreview} disabled={pending || !recipient.trim() || !amount.trim()} className="adm-btn">
            {pending ? "Checking" : "Review"}
          </button>
        )}
      </div>

      {preview && !preview.ok && <p className="adm-neg text-xs">{preview.error}</p>}

      {confirming && preview && (
        <div className="adm-card p-3 space-y-3">
          <div className="flex items-center gap-2">
            <McHead uuid={preview.recipientUuid ?? ""} name={preview.recipientName ?? ""} size={28} />
            <div className="text-sm">
              <div>
                Send <span className="adm-num adm-warn">${group(preview.amount ?? "0")}</span> to{" "}
                <span className="font-semibold">{preview.recipientName}</span>
              </div>
              <div className="text-[0.6rem] adm-faint break-all adm-num">{preview.recipientUuid}</div>
            </div>
          </div>
          <p className="text-[0.62rem] adm-neg">Sends real server currency out of the firm Treasury.</p>
          <div className="flex gap-2">
            <button type="button" onClick={doConfirm} disabled={pending} className="adm-btn adm-btn-danger">
              {pending ? "Sending" : `Confirm & send $${group(preview.amount ?? "0")}`}
            </button>
            <button type="button" onClick={() => setPreview(null)} disabled={pending} className="adm-btn">
              Cancel
            </button>
          </div>
        </div>
      )}

      {result?.ok && <p className="adm-pos text-xs">{result.message}</p>}
      {result && !result.ok && <p className="adm-neg text-xs">{result.error}</p>}
    </div>
  );
}

function KV({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 adm-card px-2 py-1.5">
      <span className="adm-faint">{k}</span>
      <span className={clsx("adm-num", strong ? "adm-warn" : "")}>${group(v)}</span>
    </div>
  );
}
