import type { Prisma } from "@/generated/prisma/client";
import type { AssetKind, TrackState } from "@/generated/prisma/enums";

/**
 * The needs-a-listen queue, defined once.
 *
 * "Waiting for a listen" is the set of states plain.ts renders as "Needs a
 * listen" or "Needs another pass". The music library's attention strip, its
 * listen-first sort and the track page's next-in-queue link all read this same
 * WHERE, so the count an operator clicks is the count they then walk through.
 */

export const LISTEN_STATES: TrackState[] = ["PENDING_REVIEW", "IN_REVIEW", "CHANGES_REQUESTED"];

export function needsListenWhere(stationId: string, kind?: AssetKind): Prisma.TrackWhereInput {
  return { stationId, state: { in: LISTEN_STATES }, ...(kind ? { kind } : {}) };
}
