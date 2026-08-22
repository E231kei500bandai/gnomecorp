import { z } from "zod";

/** Shared input validation (zod) for server actions. */

export const amountSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter a positive amount with at most 2 decimal places.");

export const withdrawSchema = z.object({
  amount: amountSchema,
});

export const transferSchema = z.object({
  recipient: z.string().trim().min(1, "Enter the recipient's Minecraft name or UUID.").max(64),
  amount: amountSchema,
});

const optionalUrl = z
  .union([
    z.string().trim().url("Enter a valid image URL."),
    z.string().trim().regex(/^\/uploads\/[A-Za-z0-9._-]+$/, "Invalid uploaded image."), // our own hosted uploads
    z.literal(""),
  ])
  .optional();
const optionalAmount = z.union([amountSchema, z.literal("")]).optional();
// Cover-image framing as a compact JSON string ({x,y,z}); validated/clamped server-side.
const optionalCoverPos = z.string().trim().max(200).optional();
const optionalInt = z.union([z.string().trim().regex(/^\d+$/), z.literal("")]).optional();

// --- Publications ---

// Categories match what DemocracyCraft actually writes about (server news,
// government, courts, towns, events); Technology/Gaming/Guides sat permanently
// empty and were replaced by Law/Towns/Events (rows remapped by migration).
export const PUBLICATION_CATEGORIES = [
  "News",
  "Politics",
  "Law",
  "Business",
  "Towns",
  "Events",
  "Culture",
  "Opinion",
  "Community",
  "Other",
] as const;

export type PublicationCategory = (typeof PUBLICATION_CATEGORIES)[number];

export const createPublicationSchema = z.object({
  title: z.string().trim().min(3, "Give your publication a name (at least 3 characters).").max(120),
  description: z.string().trim().min(10, "Add a one-line description.").max(280),
  about: z.string().trim().min(20, "Tell readers what this publication is about (at least 20 characters).").max(20000),
  category: z.enum(PUBLICATION_CATEGORIES),
  coverImageUrl: optionalUrl,
  coverPos: optionalCoverPos,
  logoUrl: optionalUrl,
});

export const editPublicationSchema = createPublicationSchema;

// --- Monetization config ---

// At least one of monthlyPrice/weeklyPrice must be provided (enforced in the action).
export const subscriptionTierSchema = z.object({
  name: z.string().trim().min(2, "Give the tier a name.").max(80),
  description: z.string().trim().min(2, "Describe what this tier offers.").max(2000),
  monthlyPrice: optionalAmount,
  weeklyPrice: optionalAmount,
  benefits: z.string().trim().max(2000).optional(),
  level: optionalInt, // higher tiers can gate TIER posts
});

export const passOptionSchema = z.object({
  name: z.string().trim().min(2, "Give the pass a name.").max(80),
  durationDays: z.string().trim().regex(/^\d+$/, "Enter a whole number of days."),
  price: amountSchema,
});

// --- Posts ---

export const postSchema = z.object({
  title: z.string().trim().min(3, "Give your post a title (at least 3 characters).").max(200),
  subtitle: z.string().trim().max(300).optional(),
  body: z.string().trim().min(1, "Write something.").max(100000),
  coverImageUrl: optionalUrl,
  coverPos: optionalCoverPos,
  visibility: z.enum(["FREE", "PAID", "TIER"]).default("FREE"),
  minTierLevel: optionalInt, // for visibility=TIER
  unlockPrice: optionalAmount, // per-post sale price (when the publication allows it)
  freeAfter: z.string().trim().optional(), // datetime-local: when a paid post auto-frees for everyone
  scheduledFor: z.string().trim().optional(), // datetime-local: publish-at time (with the "schedule" action)
  tags: z.string().trim().max(200).optional(), // comma-separated topics
});

// --- Purchases ---

export const subscribeSchema = z.object({
  tierId: z.string().trim().min(1, "Choose a tier."),
  interval: z.enum(["MONTHLY", "WEEKLY"]),
});

export const buyPassSchema = z.object({
  passOptionId: z.string().trim().min(1, "Choose a pass."),
});

// --- Engagement ---

export const commentSchema = z.object({
  // Optional: a comment may be media-only. The "body or attachment required" rule
  // is enforced in commentAction (a clearer error than a schema refinement).
  body: z.string().trim().max(2000).optional(),
  parentId: z.string().trim().optional(),
});

// --- Money out ---

export const payoutSchema = z.object({
  amount: amountSchema,
});

// Player payout of their own wallet balance to any firm by name. The firm is
// existence-checked server-side (to-firm oracle) before any funds move.
export const firmPayoutSchema = z.object({
  firmName: z.string().trim().min(1, "Enter the exact firm name.").max(64),
  amount: amountSchema,
});

// --- Profile ---

export const profileSchema = z.object({
  displayName: z.union([z.string().trim().min(2, "Display name is too short.").max(40), z.literal("")]).optional(),
  bio: z.string().trim().max(280).optional(),
});

// --- Collaboration (members + revenue share) ---

// A percentage 0..100 with up to 2 decimals ("30", "33.33", "100").
const pctSchema = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, "Enter a percentage from 0 to 100.")
  .refine((s) => Number(s) >= 0 && Number(s) <= 100, "Enter a percentage from 0 to 100.");
const optionalPct = z.union([pctSchema, z.literal("")]).optional();

export const inviteMemberSchema = z.object({
  playerName: z.string().trim().min(1, "Enter the collaborator's Minecraft name, UUID, or id.").max(64),
  role: z.enum(["CO_OWNER", "AUTHOR"]),
  revenueSharePct: optionalPct, // blank = 0%
});

export const memberUpdateSchema = z.object({
  role: z.enum(["CO_OWNER", "AUTHOR"]).optional(),
  revenueSharePct: optionalPct,
});

// Per-post revenue-share override (Phase C): a member id + their % for this post's direct unlocks.
export const postOverrideEntrySchema = z.object({
  userId: z.string().trim().min(1),
  pct: pctSchema,
});
