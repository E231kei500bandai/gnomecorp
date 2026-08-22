import { z } from "zod";
import { MAX_AMOUNT, money } from "@/lib/money";

/** Shared input validation (zod) for server actions. */

// Anti-advertising: campaigns are for DemocracyCraft server currency only, so the
// high-visibility short fields (display name, bio, campaign title + summary) may
// not carry off-site links. Catches a scheme, a "www." host, a bare domain, or a
// Discord invite - the vectors abusers use to turn a name/title into an ad.
const LINK_RE =
  /(https?:\/\/|www\.|discord\.(gg|com\/invite)|t\.me\/|\b[a-z0-9][a-z0-9-]*\.(com|net|org|io|gg|xyz|co|me|app|dev|info|biz|link|to|site|online|store|shop|fun|win|cc|tv|ru|fi)\b)/i;

/** True when the text carries no off-site link. Used as a zod refinement. */
export const hasNoLink = (v: string): boolean => !LINK_RE.test(v);
const LINK_MSG = "Links aren't allowed here - keep it to plain text.";

export const amountSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter a positive amount with at most 2 decimal places.")
  // Cap at what a NUMERIC(18,2) column can hold, or the insert overflows and 500s.
  .refine((v) => money(v).lte(MAX_AMOUNT), "That amount is too large.");

export const withdrawSchema = z.object({
  amount: amountSchema,
});

export const transferSchema = z.object({
  recipient: z.string().trim().min(1, "Enter the recipient's Minecraft name or UUID.").max(64),
  amount: amountSchema,
});

// Player payout of their own wallet balance to any firm by name. The firm is
// existence-checked server-side (to-firm oracle) before any funds move.
export const firmPayoutSchema = z.object({
  firmName: z.string().trim().min(1, "Enter the exact firm name.").max(64),
  amount: amountSchema,
});

// --- Crowdfunding ---

export const CAMPAIGN_CATEGORIES = [
  "Community",
  "Business",
  "Build Project",
  "Event",
  "Charity",
  "Politics",
  "Creative",
  "Emergency",
  "Other",
] as const;

export type CampaignCategory = (typeof CAMPAIGN_CATEGORIES)[number];

const optionalUrl = z
  .union([
    z.string().trim().url("Enter a valid image URL."),
    z.string().trim().regex(/^\/uploads\/[A-Za-z0-9._-]+$/, "Invalid uploaded image."), // our own hosted uploads
    z.literal(""),
  ])
  .optional();
// Optional money input from a form field. Tolerant of blank/whitespace (treated
// as "no amount"), a leading "$", and thousands-separator commas, so natural
// entries in the goal field like "$10,000" or "10,000.00" are accepted; the
// cleaned value is then validated as a normal amount.
const optionalAmount = z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const s = v.trim().replace(/^\$/, "").replace(/,/g, "").trim();
  return s === "" ? undefined : s;
}, amountSchema.optional());
// Cover-image framing as a compact JSON string ({x,y,z}); validated/clamped server-side.
const optionalCoverPos = z.string().trim().max(200).optional();
// A date-only string ("YYYY-MM-DD") from a <input type="date">, or blank.
const optionalDate = z.union([z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional();

// Public, high-visibility short fields: link-free so a title/summary can't be
// turned into an off-site ad. The long-form story is left alone (legit context).
const campaignTitle = z
  .string()
  .trim()
  .min(4, "Give your campaign a title (at least 4 characters).")
  .max(120)
  .refine(hasNoLink, LINK_MSG);
const campaignSummary = z
  .string()
  .trim()
  .min(10, "Add a one-line summary.")
  .max(280)
  .refine(hasNoLink, LINK_MSG);
const campaignStory = z.string().trim().min(20, "Tell your story (at least 20 characters).").max(20000);

export const createCampaignSchema = z.object({
  title: campaignTitle,
  summary: campaignSummary,
  story: campaignStory,
  category: z.enum(CAMPAIGN_CATEGORIES),
  goalAmount: optionalAmount,
  deadline: optionalDate,
  coverImageUrl: optionalUrl,
  coverPos: optionalCoverPos,
  beneficiaryType: z.enum(["SELF", "OTHER"]).default("SELF"),
  beneficiaryName: z.string().trim().max(32).optional(),
});

export const editCampaignSchema = z.object({
  title: campaignTitle,
  summary: campaignSummary,
  story: campaignStory,
  category: z.enum(CAMPAIGN_CATEGORIES),
  goalAmount: optionalAmount,
  deadline: optionalDate,
  coverImageUrl: optionalUrl,
  coverPos: optionalCoverPos,
});

export const rewardTierSchema = z.object({
  title: z.string().trim().min(2, "Give the reward a title.").max(120),
  description: z.string().trim().min(2, "Describe the reward.").max(2000),
  minAmount: amountSchema,
  // A backer cap stored in an int4 column; bound it so a giant value can't overflow the insert.
  limit: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\d+$/, "Enter a whole number.")
        .refine((v) => Number(v) <= 2_147_483_647, "That backer limit is too large."),
      z.literal(""),
    ])
    .optional(),
});

export const contributeSchema = z.object({
  amount: amountSchema,
  message: z.string().trim().max(500).optional(),
});

export const payoutSchema = z.object({
  amount: amountSchema,
});

export const campaignUpdateSchema = z.object({
  title: z.string().trim().max(120).optional(),
  body: z.string().trim().min(1, "Write an update.").max(5000),
});

export const profileSchema = z.object({
  // No display name: a player's name everywhere is their Minecraft username. Only
  // the bio is editable, and it stays link-free (anti-advertising).
  bio: z.string().trim().max(280).refine(hasNoLink, LINK_MSG).optional(),
});
