import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { Role } from "@/generated/prisma/enums";

/** A user holding any non-default role, for the admin-management panel. */
export interface StaffMember {
  id: string;
  name: string;
  role: Role;
  uuid: string | null;
}

/** Everyone with a role above USER, owner first then by seniority. */
export async function getStaffDirectory(): Promise<StaffMember[]> {
  const rows = await prisma.user.findMany({
    where: { role: { not: "USER" } },
    select: {
      id: true,
      name: true,
      role: true,
      createdAt: true,
      minecraftLink: { select: { playerName: true, uuid: true } },
    },
  });
  // Order by privilege (SUPER_ADMIN first), then oldest first within a role.
  const RANK: Record<Role, number> = {
    SUPER_ADMIN: 0,
    ADMIN: 1,
    LEGAL: 2,
    GOVERNMENT_OFFICIAL: 3,
    NETWORK_STAFF: 4,
    MODERATOR: 5,
    USER: 6,
  };
  return rows
    .sort((a, b) => RANK[a.role] - RANK[b.role] || a.createdAt.getTime() - b.createdAt.getTime())
    .map((u) => ({
      id: u.id,
      name: u.minecraftLink?.playerName || u.name?.trim() || u.id.slice(0, 8),
      role: u.role,
      uuid: u.minecraftLink?.uuid ?? null,
    }));
}
