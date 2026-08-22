import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { can, type Area } from "@/lib/rbac";
import { isLockedOut } from "@/lib/moderation";
import type { Role, ModerationStatus } from "@/generated/prisma/enums";

/**
 * Auth.js v5 configuration.
 *  - Discord OAuth (reads AUTH_DISCORD_ID / AUTH_DISCORD_SECRET from env).
 *  - Database sessions via the Prisma adapter.
 *  - `role` and `id` surfaced on the session.
 *  - Discord snowflake backfilled onto User.discordId on first link.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  // Behind Railway's proxy: trust X-Forwarded-Host/Proto so OAuth redirect_uris use
  // the public origin (AUTH_URL when set), not the internal localhost:PORT bind.
  trustHost: true,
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
    // Refuse sign-in to a BANNED account (the permanent tier). A suspended account
    // may still sign in - it only sees the lockout notice. Checked against the live
    // DB row so a ban that lands mid-session blocks the next sign-in immediately.
    async signIn({ user }) {
      if (!user?.id) return true; // brand-new account: nothing to ban yet
      const row = await prisma.user.findUnique({ where: { id: user.id }, select: { moderation: true } });
      if (row?.moderation === "BANNED") return false;
      return true;
    },
    session({ session, user }) {
      if (session.user) {
        session.user.id = user.id;
        session.user.role = (user as { role?: Role }).role ?? "USER";
        session.user.hideAiSlop = (user as { hideAiSlop?: boolean }).hideAiSlop ?? false;
        session.user.stretchyAvatars = (user as { stretchyAvatars?: boolean }).stretchyAvatars ?? false;
        session.user.moderation = (user as { moderation?: ModerationStatus }).moderation ?? "NONE";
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
  hideAiSlop: boolean;
  stretchyAvatars: boolean;
  moderation: ModerationStatus;
}

/** Returns the current session user or null. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const session = await auth();
  return (session?.user as SessionUser | undefined) ?? null;
}

/**
 * Validate a return path so /signin can only bounce to an internal page: it must
 * be a same-origin absolute path (no protocol-relative `//`, no external URLs)
 * and not /signin itself.
 */
export function safeInternalPath(p: string | null | undefined): string | null {
  // Browsers treat backslashes in URLs as slashes, so "/\evil.com" is as
  // protocol-relative (external) as "//evil.com" - reject both.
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

/**
 * Require an authenticated user who is NOT moderated. The hard enforcement boundary
 * for every mutating server action: a suspended or banned account is bounced to the
 * lockout notice instead of being allowed to publish, comment, buy, or withdraw.
 * (The (site) layout shows the same lockout for reading; this fails closed against a
 * crafted direct POST that never renders the layout.)
 */
export async function requireActiveUser(): Promise<SessionUser> {
  const user = await requireUser();
  if (isLockedOut(user.moderation)) redirect("/suspended");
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

/** Route-handler variant of requireWrite: returns a 403 Response instead of throwing. */
export async function requireWriteRoute(area: Area): Promise<SessionUser | NextResponse> {
  const user = await getCurrentUser();
  if (!user || !can(user.role, area, "write")) return new NextResponse("Forbidden", { status: 403 });
  return user;
}

/**
 * Admin gate for Route Handlers (GET/POST endpoints). Unlike requireAdmin (which
 * redirects - wrong for an API response), this returns the admin user, or a 403
 * Response to hand straight back:
 *   const guard = await requireAdminRoute();
 *   if (guard instanceof NextResponse) return guard;
 */
export async function requireAdminRoute(): Promise<SessionUser | NextResponse> {
  const user = await getCurrentUser();
  if (!user || (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN")) return new NextResponse("Forbidden", { status: 403 });
  return user;
}
