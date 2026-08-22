"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/ratelimit";
import { audit } from "@/lib/audit";
import { createCampaignApiKey, revokeCampaignApiKey } from "@/lib/campaign-api";

export interface ApiKeyFormState {
  error?: string;
  ok?: boolean;
  plaintext?: string; // the full key, returned exactly once at creation
  tokenId?: string;
}

/** Issue a campaign API key (owner only). The plaintext is only ever in this
 *  action's return value; the DB keeps the hash. */
export async function createApiKeyAction(_prev: ApiKeyFormState, formData: FormData): Promise<ApiKeyFormState> {
  const user = await requireUser();
  if (!rateLimit(`apikey-create:${user.id}`, 10, 60_000).ok) {
    return { error: "Too many requests. Please wait a moment." };
  }
  const campaignId = String(formData.get("campaignId") ?? "");
  const label = String(formData.get("label") ?? "").trim().slice(0, 60) || null;
  const c = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { ownerId: true, slug: true } });
  if (!c || c.ownerId !== user.id) return { error: "Campaign not found." };

  const r = await createCampaignApiKey(campaignId, user.id, label);
  if (!r.ok) return { error: r.error };
  await audit({
    actorType: "USER",
    actorId: user.id,
    action: "campaign.api_key_created",
    targetType: "campaign",
    targetId: campaignId,
    data: { tokenId: r.tokenId, ...(label ? { label } : {}) },
  });
  revalidatePath(`/dashboard/c/${c.slug}`);
  return { ok: true, plaintext: r.plaintext, tokenId: r.tokenId };
}

/** Revoke a key (owner only). */
export async function revokeApiKeyAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const keyId = String(formData.get("keyId") ?? "");
  const key = await prisma.campaignApiKey.findUnique({
    where: { id: keyId },
    select: { campaignId: true, tokenId: true, campaign: { select: { ownerId: true, slug: true } } },
  });
  if (!key || key.campaign.ownerId !== user.id) return;
  const revoked = await revokeCampaignApiKey(keyId);
  if (revoked) {
    await audit({
      actorType: "USER",
      actorId: user.id,
      action: "campaign.api_key_revoked",
      targetType: "campaign",
      targetId: key.campaignId,
      data: { tokenId: key.tokenId },
    });
  }
  revalidatePath(`/dashboard/c/${key.campaign.slug}`);
}
