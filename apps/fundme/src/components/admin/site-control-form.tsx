"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { setSiteStatusAction, type AdminActionState } from "@/lib/actions/admin";
import { MaintenanceScreen } from "@/components/maintenance-screen";
import {
  DEFAULT_SHUTDOWN_BG,
  DEFAULT_SHUTDOWN_HEADLINE,
  DEFAULT_SHUTDOWN_MESSAGE,
  VALID_HEX6,
} from "@/lib/site-status";

const initial: AdminActionState = {};
const PRESETS = ["#0b0b0d", "#1e2533", "#7c2d12", "#14532d", "#b45309", "#4c1d95"];

function Save() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="adm-btn adm-btn-primary">
      {pending ? "Saving" : "Save site status"}
    </button>
  );
}

export function SiteControlForm({
  initialShutdown,
  initialHeadline,
  initialMessage,
  initialBgColor,
}: {
  initialShutdown: boolean;
  initialHeadline: string;
  initialMessage: string;
  initialBgColor: string;
}) {
  const [state, action] = useActionState(setSiteStatusAction, initial);
  const [shutdown, setShutdown] = useState(initialShutdown);
  const [headline, setHeadline] = useState(initialHeadline);
  const [message, setMessage] = useState(initialMessage);
  const [bgColor, setBgColor] = useState(initialBgColor || DEFAULT_SHUTDOWN_BG);

  const pickerValue = VALID_HEX6.test(bgColor) ? bgColor : DEFAULT_SHUTDOWN_BG;

  return (
    <form action={action} className="grid gap-6 md:grid-cols-2">
      <div className="space-y-4">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="shutdown"
            checked={shutdown}
            onChange={(e) => setShutdown(e.target.checked)}
            className="h-4 w-4 accent-[var(--adm-neg)]"
          />
          <span className="text-sm font-semibold">Shut the site down for non-admins</span>
        </label>
        <p className="adm-faint text-xs leading-relaxed">
          When on, every visitor who is not an admin sees the lockout (previewed at right) instead of the site. Admins
          keep full access to this console and the public pages. The background worker and deposit ingestion keep
          running.
        </p>

        <label className="flex flex-col gap-1">
          <span className="adm-faint text-[0.58rem] uppercase">Headline</span>
          <input
            name="headline"
            value={headline}
            onChange={(e) => setHeadline(e.target.value)}
            maxLength={120}
            className="adm-input"
            placeholder={DEFAULT_SHUTDOWN_HEADLINE}
            autoComplete="off"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="adm-faint text-[0.58rem] uppercase">Message / explanation</span>
          <textarea
            name="message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={2000}
            rows={5}
            className="adm-input"
            placeholder="Explain why the site is down and roughly when it'll be back."
          />
        </label>

        <div className="flex flex-col gap-1">
          <span className="adm-faint text-[0.58rem] uppercase">Background colour</span>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="color"
              value={pickerValue}
              onChange={(e) => setBgColor(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded border-0 bg-transparent p-0"
              aria-label="Pick background colour"
            />
            <input
              name="bgColor"
              value={bgColor}
              onChange={(e) => setBgColor(e.target.value)}
              className="adm-input w-28"
              aria-label="Background colour hex"
              autoComplete="off"
            />
            {PRESETS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setBgColor(c)}
                className="h-7 w-7 rounded border border-[var(--adm-border-2)]"
                style={{ backgroundColor: c }}
                aria-label={`Use ${c}`}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <Save />
          {state.message && <span className="adm-pos text-xs">{state.message}</span>}
          {state.error && <span className="adm-neg text-xs">{state.error}</span>}
        </div>
      </div>

      <div className="space-y-2">
        <span className="adm-faint text-[0.58rem] uppercase">Live preview</span>
        <div className="overflow-hidden rounded-lg border border-[var(--adm-border)]">
          <MaintenanceScreen
            preview
            headline={headline.trim() || DEFAULT_SHUTDOWN_HEADLINE}
            message={message.trim() || DEFAULT_SHUTDOWN_MESSAGE}
            bgColor={VALID_HEX6.test(bgColor) ? bgColor : DEFAULT_SHUTDOWN_BG}
          />
        </div>
      </div>
    </form>
  );
}
