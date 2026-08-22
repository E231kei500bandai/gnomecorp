"use server";

import { requireUser, requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { userSearchWhere } from "@/lib/user-search";

export interface PlayerHit {
  id: string;
  name: string;
  uuid: string | null;
  linked: boolean;
}

/**
 * Public typeahead: linked players by Minecraft name OR uuid (case-insensitive,
 * partial). Any signed-in user may search - Minecraft names + uuids are already
 * public across the site. Used by the wallet transfer recipient + collaborator
 * invite pickers. Returns the userId so the picker can submit it unambiguously.
 */
export async function searchPlayers(query: string): Promise<PlayerHit[]> {
  await requireUser();
  const q = query.trim();
  if (q.length < 2) return [];
  const links = await prisma.minecraftLink.findMany({
    where: {
      status: "ACTIVE",
      OR: [
        { playerName: { contains: q, mode: "insensitive" } },
        { uuid: { contains: q, mode: "insensitive" } },
      ],
    },
    select: { userId: true, playerName: true, uuid: true },
    orderBy: { playerName: "asc" },
    take: 8,
  });
  return links.map((l) => ({ id: l.userId, name: l.playerName, uuid: l.uuid, linked: true }));
}

/**
 * Admin typeahead: ANY user by name / uuid / Discord / internal id (including
 * unlinked accounts). Admin-only - unlike searchPlayers it can resolve a Discord
 * id or internal id to a player, so it's gated behind requireAdmin.
 */
export async function searchUsers(query: string): Promise<PlayerHit[]> {
  await requireAdmin();
  const q = query.trim();
  if (q.length < 2) return [];
  const users = await prisma.user.findMany({
    where: userSearchWhere(q),
    select: {
      id: true,
      name: true,
      discordId: true,
      minecraftLink: { select: { playerName: true, uuid: true, status: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 8,
  });
  return users.map((u) => ({
    id: u.id,
    name: u.minecraftLink?.playerName ?? u.name ?? (u.discordId ? `@${u.discordId}` : u.id),
    uuid: u.minecraftLink?.uuid ?? null,
    linked: u.minecraftLink?.status === "ACTIVE",
  }));
}
