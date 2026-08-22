import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { can, type Area } from "@/lib/rbac";
import type { Role } from "@/generated/prisma/enums";

/**
 * Auth.js v5 configuration.
 *  - Discord OAuth (reads AUTH_DISCORD_ID / AUTH_DISCORD_SECRET from env).
 *  - Database sessions via the Prisma adapter.
 *  - `role` and `id` surfaced on the session.
 *  - Discord snowflake backfilled onto User.discordId on first link.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  session: { strategy: "database" },
  providers: [
    // Request only `identify` - not `email`. We don't use email (identity is the
    // Discord account, payouts go to the linked Minecraft account, and we send no
    // email), so we don't ask for it, and Discord's consent screen omits it.
    // Restore the default `identify email` if email notifications are ever added.
    Discord({ authorization: { params: { scope: "identify" } } }),
  ],
  pages: {
    signIn: "/signin",
  },
  callbacks: {
    session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
        session.user.role = (user as { role?: Role }).role ?? "USER";
        // Database sessions re-read the user row each request, so this reflects a
        // suspension the moment an admin applies it (even on an existing session).
        session.user.suspended = Boolean((user as { suspendedAt?: Date | null }).suspendedAt);
        session.user.suspendedReason = (user as { suspendedReason?: string | null }).suspendedReason ?? null;
      }
      return session;
    },
  },
  events: {
    async linkAccount({ user, account }) {
      if (account.provider === "discord" && user.id) {
        await prisma.user.update({
          where: { id: user.id },
          data: { discordId: account.providerAccountId },
        });
      }
    },
  },
});

export interface SessionUser {
  id: string;
  name?: string | null;
  email?: string | null;
  image?: string | null;
  role: Role;
  suspended?: boolean; // true => locked out of the whole site (see requireUser)
  suspendedReason?: string | null; // admin-written explanation shown on the lockout screen
}

/** Returns the current session user or null. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const session = await auth();
  return (session?.user as SessionUser | undefined) ?? null;
}

/** Require an authenticated user; redirect to sign-in otherwise. A suspended user
 *  is bounced home, where the site layout renders the lockout screen - this is the
 *  server-side gate that also rejects a suspended user's crafted action POSTs. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/signin");
  if (user.suspended) redirect("/");
  return user;
}

/** Require operational admin (ADMIN or the owner SUPER_ADMIN); redirect home otherwise. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") redirect("/");
  return user;
}

/**
 * Require READ access to an admin area; redirect home otherwise. Use at the top
 * of each admin route. Read-only roles (moderator/staff/legal) pass for their
 * permitted areas; everyone else is bounced.
 */
export async function requireArea(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user.role, area, "read")) redirect("/");
  return user;
}

/**
 * Assert WRITE access to an admin area inside a server action: the load-bearing
 * authz boundary (hiding a form is only cosmetic). Fails CLOSED by throwing, so a
 * read-only role that crafts a direct POST is rejected.
 */
export async function requireWrite(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user.role, area, "write")) {
    throw new Error(`Forbidden: your role cannot modify ${area}.`);
  }
  return user;
}
