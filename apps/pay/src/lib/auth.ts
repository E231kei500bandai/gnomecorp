import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { can, isSiteAdmin, type Area } from "@/lib/rbac";
import type { Role } from "@/generated/prisma/enums";

/**
 * Auth.js v5 configuration.
 *  - Discord OAuth (the SAME shared app the three sites use, so a Discord login
 *    is the same identity across all of GnomeCorp).
 *  - Database sessions via the Prisma adapter.
 *  - `role` and `id` surfaced on the session.
 *  - Discord snowflake backfilled onto User.discordId on first link - this is
 *    the canonical cross-site join key.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  // Required for prod behind Railway's proxy: the AUTH_TRUST_HOST env var alone
  // did not enable host-trust in this Auth.js v5 build (the deployed Discord
  // sign-in otherwise builds a localhost redirect_uri). See gnomestack-railway notes.
  trustHost: true,
  session: { strategy: "database" },
  providers: [
    Discord({ authorization: { params: { scope: "identify" } } }),
  ],
  pages: { signIn: "/signin" },
  callbacks: {
    session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
        session.user.role = (user as { role?: Role }).role ?? "USER";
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
}

/** Returns the current session user or null. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const session = await auth();
  return (session?.user as SessionUser | undefined) ?? null;
}

/**
 * Validate a return path so /signin can only bounce to an internal page: a same-origin
 * absolute path (no protocol-relative `//` or `/\`, no external URL) and not /signin.
 */
export function safeInternalPath(p: string | null | undefined): string | null {
  if (!p || !p.startsWith("/") || p.startsWith("//") || p.startsWith("/\\") || p.startsWith("/signin")) return null;
  return p;
}

/** Require an authenticated user; redirect to sign-in (carrying a return path) otherwise. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) {
    const from = safeInternalPath((await headers()).get("x-pathname"));
    redirect(from ? `/signin?from=${encodeURIComponent(from)}` : "/signin");
  }
  return user;
}

/** Require an admin (ADMIN or the owner SUPER_ADMIN); redirect home otherwise. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (!isSiteAdmin(user.role)) redirect("/");
  return user;
}

/**
 * Require READ access to an admin area; redirect home otherwise. Use at the top
 * of each admin route.
 */
export async function requireArea(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user.role, area, "read")) redirect("/");
  return user;
}

/**
 * Assert WRITE access to an admin area inside a server action: the load-bearing
 * authz boundary (hiding a form is only cosmetic). Re-checks the role from the DB
 * (not the request session) and fails CLOSED by throwing, so a demoted role that
 * crafts a direct POST is rejected even mid-session.
 */
export async function requireWrite(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  const fresh = await prisma.user.findUnique({ where: { id: user.id }, select: { role: true } });
  if (!fresh || !can(fresh.role, area, "write")) {
    throw new Error(`Forbidden: your role cannot modify ${area}.`);
  }
  return { ...user, role: fresh.role };
}
