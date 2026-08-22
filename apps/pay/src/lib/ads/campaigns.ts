import "@/lib/server-guard";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { money } from "@/lib/money";
import { isWholeCents } from "./money";
import { isValidTimeZone } from "./daypart";

/**
 * Campaign input validation. Enforces the money and targeting invariants at the
 * boundary so an approved-but-undeliverable campaign can't exist: whole-cent bids
 * at/above the floor, budgets that can clear at least one impression, a sane
 * daypart window, and a valid fixed timezone.
 */

const hour = z.number().int().min(0).max(23);
const decimalStr = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "must be a positive amount");

export const campaignInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    maxBid: decimalStr,
    totalBudget: decimalStr,
    dailyBudget: decimalStr.optional().nullable(),
    zones: z.array(z.string()).default([]), // targeted ad-unit ids on the campaign's publisher
    countries: z.array(z.string()).default([]),
    daypartStart: hour.optional().nullable(),
    daypartEnd: hour.optional().nullable(),
    fixedStart: hour.optional().nullable(),
    fixedEnd: hour.optional().nullable(),
    fixedTz: z.string().optional().nullable(),
    freqCapDaily: z.number().int().min(1).max(100).default(3),
    startAt: z.string().datetime().optional().nullable(),
    endAt: z.string().datetime().optional().nullable(),
  })
  .superRefine((v, ctx) => {
    const minPrice = money(env.adsMinPrice());
    const bid = money(v.maxBid);
    if (!isWholeCents(bid)) ctx.addIssue({ code: "custom", message: "maxBid must be whole cents", path: ["maxBid"] });
    if (bid.lt(minPrice))
      ctx.addIssue({ code: "custom", message: `maxBid must be at least $${minPrice.toFixed(2)}`, path: ["maxBid"] });
    if (money(v.totalBudget).lt(bid))
      ctx.addIssue({ code: "custom", message: "totalBudget must be at least maxBid", path: ["totalBudget"] });
    if (v.dailyBudget != null && money(v.dailyBudget).lt(bid))
      ctx.addIssue({ code: "custom", message: "dailyBudget must be at least maxBid", path: ["dailyBudget"] });
    const dpSet = v.daypartStart != null || v.daypartEnd != null;
    if (dpSet && (v.daypartStart == null || v.daypartEnd == null))
      ctx.addIssue({ code: "custom", message: "daypart needs both start and end", path: ["daypartStart"] });
    if (v.daypartStart != null && v.daypartStart === v.daypartEnd)
      ctx.addIssue({ code: "custom", message: "daypart start and end must differ", path: ["daypartEnd"] });
    const fxSet = v.fixedStart != null || v.fixedEnd != null || v.fixedTz != null;
    if (fxSet && (v.fixedStart == null || v.fixedEnd == null || !v.fixedTz))
      ctx.addIssue({ code: "custom", message: "fixed window needs start, end and tz", path: ["fixedStart"] });
    if (v.fixedStart != null && v.fixedStart === v.fixedEnd)
      ctx.addIssue({ code: "custom", message: "fixed start and end must differ", path: ["fixedEnd"] });
    if (v.fixedTz && !isValidTimeZone(v.fixedTz))
      ctx.addIssue({ code: "custom", message: "invalid timezone", path: ["fixedTz"] });
    const badCountries = v.countries.map((c) => c.trim()).filter((c) => !/^[A-Za-z]{2}$/.test(c));
    if (badCountries.length)
      ctx.addIssue({
        code: "custom",
        message: `Countries must be 2-letter codes like AU, US, GB. Leave blank for worldwide (got: ${badCountries.join(", ")})`,
        path: ["countries"],
      });
  });

export type CampaignInput = z.infer<typeof campaignInputSchema>;

/** Validate the targeted ad-unit ids exist, are ACTIVE, and belong to this publisher. */
export async function validateTargets(publisherId: string, zones: string[]): Promise<string | null> {
  if (zones.length === 0) return null;
  const found = await prisma.zone.findMany({
    where: { id: { in: zones }, status: "ACTIVE", publisherId },
    select: { id: true },
  });
  const ok = new Set(found.map((z) => z.id));
  const missing = zones.filter((id) => !ok.has(id));
  if (missing.length) return `unknown ad unit(s) for this site: ${missing.join(", ")}`;
  return null;
}

/** Create a DRAFT campaign for an account on a publisher, after validation. */
export async function createCampaign(
  accountId: string,
  publisherId: string,
  landingUrl: string,
  input: CampaignInput,
) {
  return prisma.campaign.create({
    data: {
      accountId,
      publisherId,
      landingUrl,
      name: input.name,
      status: "DRAFT",
      zones: input.zones,
      countries: [], // country targeting removed: no geo-IP backend, so it excluded campaigns from every auction
      daypartStart: input.daypartStart ?? null,
      daypartEnd: input.daypartEnd ?? null,
      fixedStart: input.fixedStart ?? null,
      fixedEnd: input.fixedEnd ?? null,
      fixedTz: input.fixedTz ?? null,
      freqCapDaily: input.freqCapDaily,
      maxBid: money(input.maxBid).toFixed(2),
      totalBudget: money(input.totalBudget).toFixed(2),
      dailyBudget: input.dailyBudget != null ? money(input.dailyBudget).toFixed(2) : null,
      startAt: input.startAt ? new Date(input.startAt) : null,
      endAt: input.endAt ? new Date(input.endAt) : null,
    },
  });
}
