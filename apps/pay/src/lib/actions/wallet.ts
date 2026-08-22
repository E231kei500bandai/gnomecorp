"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { getViewerIdentity } from "@/lib/ads/viewer";
import { dcapi, DcapiError } from "@/lib/dcapi/client";
import { ALL_SITES, type SiteKey } from "@/lib/env";
import { SITE_LABEL } from "@/lib/sites/labels";
import { initiateMoneyOp, crossSiteTransfer, type MoneyOpKind } from "@/lib/money/orchestrator";

/**
 * Resolve a typed recipient against the Treasury so the sender confirms the real
 * account BEFORE any money is reserved. Players resolve by name -> uuid; firms
 * resolve by exact name. This is the guard against a typo landing on the wrong
 * account (the decided "any player or firm, with resolve and confirm").
 */
export async function resolveRecipient(
  kind: "transfer_player" | "transfer_firm",
  value: string,
): Promise<{ ok: true; label: string; toUuid?: string; toFirm?: string } | { ok: false; error: string }> {
  await requireUser();
  const v = value.trim();
  if (!v) return { ok: false, error: "Enter who to send to." };
  try {
    if (kind === "transfer_player") {
      const { data } = await dcapi.getAccountByPlayer({ name: v });
      return { ok: true, label: data.playerName, toUuid: data.playerUuid };
    }
    const { data } = await dcapi.getPublicFirm(v);
    if (data.archived) return { ok: false, error: "That firm is archived." };
    return { ok: true, label: data.displayName, toFirm: data.displayName };
  } catch (e) {
    // A Treasury outage must not read as "that recipient does not exist"; only a
    // real 404 means not-found. Nothing internal (raw messages) reaches the UI.
    if (e instanceof DcapiError && e.status === 404) {
      return {
        ok: false,
        error: kind === "transfer_player" ? "No player with that name was found." : "No firm with that exact name exists.",
      };
    }
    if (e instanceof DcapiError && e.isTransient) {
      return { ok: false, error: "The treasury is not responding right now. Try again in a minute." };
    }
    return { ok: false, error: "That lookup failed. Try again in a minute." };
  }
}

export async function submitMoneyOp(input: {
  site: string;
  kind: MoneyOpKind | "cross_site";
  amount: string;
  toUuid?: string;
  toFirm?: string;
  toLabel?: string;
  toSite?: string;
  ack: boolean;
  clientToken?: string;
}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  await requireUser();
  const identity = await getViewerIdentity();
  if (!identity) return { ok: false, error: "Link your Minecraft account first." };
  if (!(ALL_SITES as readonly string[]).includes(input.site)) return { ok: false, error: "Unknown site." };
  const amount = input.amount.replace(/,/g, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    return { ok: false, error: "Enter a valid amount." };
  }

  if (input.kind === "cross_site") {
    if (!input.toSite || !(ALL_SITES as readonly string[]).includes(input.toSite)) {
      return { ok: false, error: "Pick a destination site." };
    }
    const res = await crossSiteTransfer({
      identityId: identity.id,
      fromSite: input.site as SiteKey,
      toSite: input.toSite as SiteKey,
      amount,
      clientToken: input.clientToken,
    });
    revalidatePath("/wallet");
    if (!res.ok) return res;
    const to = SITE_LABEL[input.toSite] ?? input.toSite;
    return {
      ok: true,
      message:
        res.status === "SENT"
          ? `Moved $${amount} to ${to}.`
          : `Your $${amount} to ${to} is processing and will land shortly.`,
    };
  }

  if (input.kind === "transfer_player" && !input.toUuid) return { ok: false, error: "Confirm the recipient first." };
  if (input.kind === "transfer_firm" && !input.toFirm) return { ok: false, error: "Confirm the firm first." };

  const res = await initiateMoneyOp({
    identityId: identity.id,
    site: input.site as SiteKey,
    kind: input.kind,
    amount,
    toUuid: input.toUuid ?? null,
    toFirm: input.toFirm ?? null,
    toLabel: input.toLabel ?? null,
    ack: input.ack,
    clientToken: input.clientToken,
  });
  revalidatePath("/wallet");
  if (!res.ok) return res;
  const dest =
    input.kind === "withdraw" ? "your Minecraft account" : input.toLabel ? input.toLabel : "the recipient";
  const msg =
    res.status === "SENT"
      ? `Sent $${amount} to ${dest}.`
      : `Your $${amount} to ${dest} is processing and will land shortly.`;
  return { ok: true, message: msg };
}
