// OpenAPI 3.1 document for the campaign API (/api/v1). Single source of truth:
// served raw at GET /api/v1/openapi.json and rendered at /developers. Keep this
// in lockstep with src/lib/campaign-api.ts and the /api/v1 route handlers.

export interface SpecSchema {
  type?: string;
  format?: string;
  description?: string;
  enum?: readonly string[];
  nullable?: boolean;
  properties?: Record<string, SpecSchema>;
  required?: readonly string[];
  items?: SpecSchema;
  $ref?: string;
  example?: unknown;
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

export interface SpecParameter {
  name: string;
  in: "query" | "path";
  required?: boolean;
  description: string;
  schema: SpecSchema;
}

export interface SpecResponse {
  description: string;
  schema?: SpecSchema;
  example?: unknown;
}

export interface SpecOperation {
  method: "GET" | "POST";
  path: string;
  summary: string;
  description?: string;
  parameters?: readonly SpecParameter[];
  requestBody?: { schema: SpecSchema; example?: unknown };
  responses: Record<string, SpecResponse>;
}

const MONEY = { type: "string", description: "Decimal string, two places.", example: "25.00" } satisfies SpecSchema;
const ISO = { type: "string", format: "date-time", description: "ISO 8601 UTC." } satisfies SpecSchema;
const ISO_NULL = { ...ISO, nullable: true } satisfies SpecSchema;

export const API_SCHEMAS: Record<string, SpecSchema> = {
  Error: {
    type: "object",
    required: ["error"],
    properties: {
      error: { type: "string", description: "Machine code, e.g. UNAUTHORIZED, NOT_FOUND, RATE_LIMITED." },
      message: { type: "string", description: "Optional human detail." },
    },
  },
  RewardTier: {
    type: "object",
    required: ["id", "title", "description", "minAmount", "limit", "claimed", "soldOut"],
    properties: {
      id: { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      minAmount: { ...MONEY, description: "Minimum gift to claim this tier. Decimal string, two places." },
      limit: { type: "integer", nullable: true, description: "Max claims, null = unlimited." },
      claimed: { type: "integer" },
      soldOut: { type: "boolean" },
    },
  },
  Campaign: {
    type: "object",
    required: [
      "id", "slug", "title", "status", "goalAmount", "deadline", "raisedGross", "raisedNet",
      "backerCount", "contributionCount", "createdAt", "rewardTiers",
    ],
    properties: {
      id: { type: "string" },
      slug: { type: "string" },
      title: { type: "string" },
      status: { type: "string", enum: ["DRAFT", "PENDING_REVIEW", "ACTIVE", "PAUSED", "SUSPENDED", "CLOSED"] },
      goalAmount: { ...MONEY, nullable: true, description: "Null = open-ended. Decimal string, two places." },
      deadline: ISO_NULL,
      raisedGross: MONEY,
      raisedNet: MONEY,
      backerCount: { type: "integer", description: "Distinct contributors with a non-refunded gift." },
      contributionCount: { type: "integer", description: "Non-refunded gifts." },
      createdAt: ISO,
      rewardTiers: { type: "array", items: { $ref: "#/components/schemas/RewardTier" } },
    },
  },
  BackerIdentity: {
    type: "object",
    required: ["name", "mcUuid", "mcName"],
    properties: {
      name: { type: "string", description: "Display name (Minecraft name when linked)." },
      mcUuid: {
        type: "string",
        nullable: true,
        description: "Verified Minecraft UUID, null when the backer has no active link.",
      },
      mcName: { type: "string", nullable: true },
    },
  },
  ContributionReward: {
    type: "object",
    required: ["tierId", "title", "delivered", "deliveredAt"],
    properties: {
      tierId: { type: "string" },
      title: { type: "string" },
      delivered: { type: "boolean" },
      deliveredAt: ISO_NULL,
    },
  },
  Contribution: {
    type: "object",
    required: ["id", "createdAt", "gross", "net", "message", "anonymous", "refunded", "refundedAt", "reward"],
    properties: {
      id: { type: "string" },
      createdAt: ISO,
      gross: MONEY,
      net: MONEY,
      message: { type: "string", nullable: true },
      anonymous: { type: "boolean", description: "Hidden on the public page." },
      refunded: { type: "boolean" },
      refundedAt: ISO_NULL,
      reward: { $ref: "#/components/schemas/ContributionReward", nullable: true },
      backer: { $ref: "#/components/schemas/BackerIdentity", description: "Present on /contributions items only." },
    },
  },
  BackerReward: {
    type: "object",
    required: ["contributionId", "tierId", "title", "claimedAt", "delivered", "deliveredAt", "refunded"],
    properties: {
      contributionId: { type: "string" },
      tierId: { type: "string" },
      title: { type: "string" },
      claimedAt: ISO,
      delivered: { type: "boolean" },
      deliveredAt: ISO_NULL,
      refunded: { type: "boolean" },
    },
  },
  BackerSummary: {
    type: "object",
    required: [
      "name", "mcUuid", "mcName", "anonymous", "totalGross", "totalNet",
      "contributionCount", "firstContributedAt", "lastContributedAt", "rewards",
    ],
    properties: {
      name: { type: "string" },
      mcUuid: { type: "string", nullable: true },
      mcName: { type: "string", nullable: true },
      anonymous: {
        type: "boolean",
        description: "Every gift was anonymous; the backer never appears on the public page.",
      },
      totalGross: { ...MONEY, description: "Sum of non-refunded gifts. Decimal string, two places." },
      totalNet: MONEY,
      contributionCount: { type: "integer", description: "Non-refunded gifts." },
      firstContributedAt: ISO_NULL,
      lastContributedAt: ISO_NULL,
      rewards: { type: "array", items: { $ref: "#/components/schemas/BackerReward" } },
    },
  },
  BackerLookup: {
    type: "object",
    required: ["backer", "contributions"],
    properties: {
      backer: { $ref: "#/components/schemas/BackerSummary" },
      contributions: {
        type: "array",
        items: { $ref: "#/components/schemas/Contribution" },
        description: "Oldest first, refunded included.",
      },
    },
  },
  BackersPage: {
    type: "object",
    required: ["items", "nextCursor"],
    properties: {
      items: { type: "array", items: { $ref: "#/components/schemas/BackerSummary" } },
      nextCursor: { type: "string", nullable: true, description: "Pass as ?cursor= for the next page. Null = end." },
    },
  },
  ContributionsPage: {
    type: "object",
    required: ["items", "nextCursor"],
    properties: {
      items: { type: "array", items: { $ref: "#/components/schemas/Contribution" } },
      nextCursor: { type: "string", nullable: true, description: "Pass as ?cursor= for the next page. Null = end." },
    },
  },
  FulfillRequest: {
    type: "object",
    required: ["delivered"],
    properties: { delivered: { type: "boolean", description: "True marks the reward delivered, false clears it." } },
  },
  FulfillResult: {
    type: "object",
    required: ["id", "delivered", "deliveredAt"],
    properties: { id: { type: "string" }, delivered: { type: "boolean" }, deliveredAt: ISO_NULL },
  },
};

const MC_UUID_PARAM: SpecParameter = {
  name: "mc_uuid",
  in: "query",
  description: "Minecraft UUID, dashed or undashed, any case. Active links only.",
  schema: { type: "string", example: "069a79f4-44e9-4726-a5be-fca90e38aaf5" },
};

const DISCORD_ID_PARAM: SpecParameter = {
  name: "discord_id",
  in: "query",
  description: "Discord user id (numeric snowflake).",
  schema: { type: "string", example: "80351110224678912" },
};

const CURSOR_PARAM: SpecParameter = {
  name: "cursor",
  in: "query",
  description: "From the previous page's nextCursor.",
  schema: { type: "string" },
};

const LIMIT_PARAM: SpecParameter = {
  name: "limit",
  in: "query",
  description: "Page size.",
  schema: { type: "integer", default: 100, minimum: 1, maximum: 200 },
};

function errorResponse(description: string, codes: string): SpecResponse {
  return { description: `${description} Codes: ${codes}.`, schema: { $ref: "#/components/schemas/Error" } };
}

const COMMON_ERRORS: Record<string, SpecResponse> = {
  "401": errorResponse("Missing, malformed, revoked, or wrong key.", "UNAUTHORIZED"),
  "403": errorResponse("The key's campaign or its owner is suspended.", "OWNER_SUSPENDED, CAMPAIGN_SUSPENDED"),
  "429": errorResponse("Over 120 requests per minute for this key.", "RATE_LIMITED"),
  "503": errorResponse("The site is locked down.", "SITE_LOCKED"),
};

export const API_OPERATIONS: readonly SpecOperation[] = [
  {
    method: "GET",
    path: "/api/v1/campaign",
    summary: "The key's campaign",
    responses: {
      "200": {
        description: "Campaign summary.",
        schema: { $ref: "#/components/schemas/Campaign" },
        example: {
          id: "cmp123", slug: "spawn-castle", title: "Spawn castle", status: "ACTIVE",
          goalAmount: "50000.00", deadline: null, raisedGross: "512.40", raisedNet: "512.40",
          backerCount: 4, contributionCount: 5, createdAt: "2026-06-03T09:01:20.305Z",
          rewardTiers: [{ id: "tier1", title: "Bronze", description: "A thank-you sign at spawn", minAmount: "10.00", limit: null, claimed: 2, soldOut: false }],
        },
      },
      ...COMMON_ERRORS,
    },
  },
  {
    method: "GET",
    path: "/api/v1/backer",
    summary: "Look up one backer",
    description: "Pass exactly one of mc_uuid or discord_id. Unknown identity and a user who never backed both return 404.",
    parameters: [MC_UUID_PARAM, DISCORD_ID_PARAM],
    responses: {
      "200": {
        description: "Totals, reward claims, and gift history.",
        schema: { $ref: "#/components/schemas/BackerLookup" },
        example: {
          backer: {
            name: "Notch", mcUuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5", mcName: "Notch",
            anonymous: false, totalGross: "25.00", totalNet: "25.00", contributionCount: 1,
            firstContributedAt: "2026-07-05T19:10:04.995Z", lastContributedAt: "2026-07-05T19:10:04.995Z",
            rewards: [{ contributionId: "ct1", tierId: "tier1", title: "Bronze", claimedAt: "2026-07-05T19:10:04.995Z", delivered: false, deliveredAt: null, refunded: false }],
          },
          contributions: [{
            id: "ct1", createdAt: "2026-07-05T19:10:04.995Z", gross: "25.00", net: "25.00",
            message: "Good luck!", anonymous: false, refunded: false, refundedAt: null,
            reward: { tierId: "tier1", title: "Bronze", delivered: false, deliveredAt: null },
          }],
        },
      },
      "400": errorResponse("Zero or two identifiers, or a malformed one.", "BAD_REQUEST"),
      "404": errorResponse("Not a backer of this campaign.", "NOT_FOUND"),
      ...COMMON_ERRORS,
    },
  },
  {
    method: "GET",
    path: "/api/v1/backers",
    summary: "List distinct backers",
    description: "Backers with at least one non-refunded gift.",
    parameters: [CURSOR_PARAM, LIMIT_PARAM],
    responses: {
      "200": { description: "One page of backers.", schema: { $ref: "#/components/schemas/BackersPage" } },
      ...COMMON_ERRORS,
    },
  },
  {
    method: "GET",
    path: "/api/v1/contributions",
    summary: "List contributions",
    description: "Ordered oldest first.",
    parameters: [
      CURSOR_PARAM,
      LIMIT_PARAM,
      { name: "reward_tier_id", in: "query", description: "Only gifts that claimed this tier.", schema: { type: "string" } },
      { name: "fulfilled", in: "query", description: "Filter on reward delivery state.", schema: { type: "string", enum: ["true", "false"] } },
      { name: "refunded", in: "query", description: "Filter on refund state.", schema: { type: "string", enum: ["true", "false"] } },
      { ...MC_UUID_PARAM, description: "Only gifts from this backer (active links only). At most one of mc_uuid / discord_id." },
      { ...DISCORD_ID_PARAM, description: "Only gifts from this backer. Unknown identity returns an empty page." },
    ],
    responses: {
      "200": { description: "One page of contributions.", schema: { $ref: "#/components/schemas/ContributionsPage" } },
      "400": errorResponse("Malformed filter.", "BAD_REQUEST"),
      ...COMMON_ERRORS,
    },
  },
  {
    method: "POST",
    path: "/api/v1/contributions/{id}/fulfill",
    summary: "Mark a reward delivered",
    description: "Reward-claiming gifts only; refunded gifts refused. Audited.",
    parameters: [{ name: "id", in: "path", required: true, description: "Contribution id.", schema: { type: "string" } }],
    requestBody: { schema: { $ref: "#/components/schemas/FulfillRequest" }, example: { delivered: true } },
    responses: {
      "200": { description: "New delivery state.", schema: { $ref: "#/components/schemas/FulfillResult" }, example: { id: "ct1", delivered: true, deliveredAt: "2026-07-08T09:14:49.636Z" } },
      "400": errorResponse("Body is not {\"delivered\": true|false}.", "BAD_REQUEST"),
      "404": errorResponse("No such contribution on this campaign.", "NOT_FOUND"),
      "422": errorResponse("The gift claimed no reward, or was refunded.", "NO_REWARD_CLAIMED, CONTRIBUTION_REFUNDED"),
      ...COMMON_ERRORS,
    },
  },
];

/** The document served at /api/v1/openapi.json (importable into Swagger UI,
 *  Postman, or a code generator). */
export function buildOpenApiDocument(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of API_OPERATIONS) {
    const responses: Record<string, unknown> = {};
    for (const [status, r] of Object.entries(op.responses)) {
      responses[status] = {
        description: r.description,
        ...(r.schema
          ? { content: { "application/json": { schema: r.schema, ...(r.example !== undefined ? { example: r.example } : {}) } } }
          : {}),
      };
    }
    paths[op.path] = {
      ...paths[op.path],
      [op.method.toLowerCase()]: {
        summary: op.summary,
        ...(op.description ? { description: op.description } : {}),
        ...(op.parameters?.length ? { parameters: op.parameters } : {}),
        ...(op.requestBody
          ? {
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: op.requestBody.schema,
                    ...(op.requestBody.example !== undefined ? { example: op.requestBody.example } : {}),
                  },
                },
              },
            }
          : {}),
        responses,
        security: [{ campaignApiKey: [] }],
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "GnomeFundMe campaign API",
      version: "1.0.0",
      description:
        "Keys are issued on the campaign manage page API tab and are scoped to one campaign. A key reads its campaign's backers with the owner's visibility; anonymous gifts are flagged. Responses never contain backer Discord ids. Money values are decimal strings with two places. Timestamps are ISO 8601 UTC. 120 requests per minute per key.",
    },
    servers: [{ url: "https://gnomefundme.org" }],
    security: [{ campaignApiKey: [] }],
    components: {
      securitySchemes: {
        campaignApiKey: {
          type: "http",
          scheme: "bearer",
          description: "Authorization: Bearer <key>. The key is shown once at creation.",
        },
      },
      schemas: API_SCHEMAS,
    },
    paths,
  };
}
