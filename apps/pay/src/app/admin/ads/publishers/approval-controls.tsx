"use client";

import { useActionState, useState, useTransition } from "react";
import { approvePublisherAction, previewPayoutDestination } from "@/lib/actions/publishers";
import { AdmSubmit, Msg, type AdminActionState } from "@/components/admin/forms";

const lbl = "flex flex-col gap-1 text-[10px] uppercase tracking-wide adm-faint";
const initial: AdminActionState = {};

/**
 * Publisher approval. The server resolves + verifies the destination it will freeze
 * (the requested player-self or firm), so the common case is a one-click Approve.
 * An admin may override to any other account, but only with a written justification,
 * and the override is resolved + verified too (never a trusted typed number). Preview
 * shows the exact account the server will use before committing.
 */
export function ApprovalControls({ publisherId, requested }: { publisherId: string; requested: string }) {
  const [mode, setMode] = useState("");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<"PLAYER" | "FIRM">("FIRM");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [state, formAction] = useActionState(approvePublisherAction, initial);

  const runPreview = () =>
    start(async () => {
      setPreview("Resolving");
      const r = await previewPayoutDestination(publisherId, mode ? { mode, value, kind } : undefined);
      setPreview(r.ok ? `Will pay: ${r.dest.kind} ${r.dest.label} = account ${r.dest.accountId}` : r.error);
    });

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={publisherId} />
      <div className="text-xs adm-dim">
        Requested: <span className="text-[color:var(--adm-text)]">{requested}</span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className={lbl}>
          Destination
          <select name="overrideMode" value={mode} onChange={(e) => setMode(e.target.value)} className="adm-select">
            <option value="">Requested (default)</option>
            <option value="player">Override: player name</option>
            <option value="firm">Override: firm name</option>
            <option value="account">Override: account id</option>
          </select>
        </label>
        {mode !== "" && (
          <label className={lbl}>
            Value
            <input
              name="overrideValue"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={mode === "account" ? "117221" : mode === "firm" ? "Acme Co" : "PlayerName"}
              className="adm-input w-32"
            />
          </label>
        )}
        {mode === "account" && (
          <label className={lbl}>
            Kind
            <select
              name="payoutKind"
              value={kind}
              onChange={(e) => setKind(e.target.value as "PLAYER" | "FIRM")}
              className="adm-select"
            >
              <option value="FIRM">Firm</option>
              <option value="PLAYER">Player</option>
            </select>
          </label>
        )}
        <button type="button" onClick={runPreview} disabled={pending} className="adm-btn text-[11px]">
          {pending ? "Resolving" : "Preview"}
        </button>
      </div>
      {mode !== "" && (
        <input
          name="overrideNote"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Justification (required to override the requested destination)"
          className="adm-input w-full"
        />
      )}
      {preview && <p className="text-[11px] adm-dim">{preview}</p>}
      <div className="flex items-center gap-2">
        <AdmSubmit variant="primary" pendingLabel="Approving...">
          Approve
        </AdmSubmit>
        <Msg state={state} />
      </div>
    </form>
  );
}
