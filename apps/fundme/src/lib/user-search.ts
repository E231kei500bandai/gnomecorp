import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";

/**
 * Match a user by ANY identifier: internal id (exact), Discord display name,
 * Discord id, linked Minecraft name, or Minecraft uuid (all `contains`,
 * case-insensitive). Shared by the admin roster (`getPlayerDirectory`) and the
 * admin user typeahead (`searchUsers`) so "search by name / uuid / discord / id"
 * means the same thing everywhere.
 */
export function userSearchWhere(query: string): Prisma.UserWhereInput {
  const q = query.trim();
  return {
    OR: [
      { id: q },
      { name: { contains: q, mode: "insensitive" } },
      { discordId: { contains: q, mode: "insensitive" } },
      { minecraftLink: { playerName: { contains: q, mode: "insensitive" } } },
      { minecraftLink: { uuid: { contains: q, mode: "insensitive" } } },
    ],
  };
}

/**
 * Build a case-insensitive "contains" pattern for a raw-SQL ILIKE, escaping the
 * LIKE wildcards (% _ \) so the input matches as a literal substring. Postgres
 * uses backslash as LIKE's default escape char, so no ESCAPE clause is needed.
 * Mirrors how Prisma `contains` escapes metacharacters (see userSearchWhere),
 * which matters for Minecraft names where `_` is a common literal character.
 */
export function likeContains(query: string): string {
  return `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/**
 * Resolve a typed identifier OR a picked user id to exactly one userId. Unique
 * keys (internal id, Discord id, MC uuid) are tried first, then exact names (MC
 * playerName, then Discord display name), case-insensitive. Returns null if
 * nothing matches.
 *
 * `publicOnly` (used by user-facing flows such as wallet transfers) restricts to
 * the public identifiers - id / MC name / uuid - so a normal user can't resolve
 * someone by their Discord id or Discord display name.
 */
export async function resolveUserId(identifier: string, opts?: { publicOnly?: boolean }): Promise<string | null> {
  const s = identifier.trim();
  if (!s) return null;

  const uniqueOr: Prisma.UserWhereInput[] = [{ id: s }, { minecraftLink: { uuid: s } }];
  if (!opts?.publicOnly) uniqueOr.push({ discordId: s });
  const byUnique = await prisma.user.findFirst({ where: { OR: uniqueOr }, select: { id: true } });
  if (byUnique) return byUnique.id;

  const nameOr: Prisma.UserWhereInput[] = [{ minecraftLink: { playerName: { equals: s, mode: "insensitive" } } }];
  if (!opts?.publicOnly) nameOr.push({ name: { equals: s, mode: "insensitive" } });
  const byName = await prisma.user.findFirst({ where: { OR: nameOr }, select: { id: true } });
  return byName?.id ?? null;
}
