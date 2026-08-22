import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import Credentials from "next-auth/providers/credentials";
import type { Provider } from "next-auth/providers";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { can, canSeeAnyAdmin, isStationAdmin, type Area, type Verb } from "@/lib/rbac";
import type { Role } from "@/generated/prisma/enums";

/**
 * Auth.js v5 configuration plus every gate that reads it. The estate keeps these in
 * one file (apps/pay/src/lib/auth.ts is the reference); there is no src/auth.ts.
 *
 *  - Discord OAuth, the SAME shared app the other estate sites use, so a Discord
 *    login is one identity across GnomeCorp. Registered only when configured.
 *  - A local-operator Credentials provider for a clone with no secrets at all.
 *  - `role` and `id` surfaced on the session.
 *  - Discord snowflake backfilled onto User.discordId on first link, which is the
 *    canonical cross-site join key.
 */

/** The station runs on a laptop with no vendor account. Both halves of this must
 *  hold; see env.devAuthEnabled for why NODE_ENV alone is the real lock. */
const DEV_AUTH = env.devAuthEnabled();

/** Stable identity for the local operator, so repeated dev sign-ins reuse one row. */
const DEV_OPERATOR_EMAIL = "operator@gnomeradio.local";

const providers: Provider[] = [];

if (env.discordConfigured()) {
  providers.push(Discord({ authorization: { params: { scope: "identify" } } }));
}

if (DEV_AUTH) {
  providers.push(
    Credentials({
      id: "dev-operator",
      name: "Local operator",
      credentials: {},
      async authorize() {
        // Creates the row on first use and re-asserts the role on every sign-in, so a
        // local database wiped between sessions still lands on a working studio.
        const user = await prisma.user.upsert({
          where: { email: DEV_OPERATOR_EMAIL },
          create: { email: DEV_OPERATOR_EMAIL, name: "Local operator", role: "SUPER_ADMIN" },
          update: { role: "SUPER_ADMIN" },
          select: { id: true, name: true, email: true },
        });
        return user;
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  // Required behind Railway's proxy: the AUTH_TRUST_HOST env var alone did not enable
  // host-trust in this Auth.js build, and the deployed Discord sign-in then builds a
  // localhost redirect_uri.
  trustHost: true,
  // Credentials sign-in only works with JWT sessions, so the local no-secrets path
  // forces the strategy. Production has no Credentials provider and keeps database
  // sessions like the rest of the estate. Both branches are covered below.
  session: { strategy: DEV_AUTH ? "jwt" : "database" },
  providers,
  pages: { signIn: "/signin" },
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id) token.uid = user.id;
      // Re-read the role rather than freezing it into the token: a demotion has to
      // take effect on the next request, not on the next sign-in.
      if (token.uid) {
        const fresh = await prisma.user.findUnique({ where: { id: token.uid }, select: { role: true } });
        token.role = fresh?.role ?? "USER";
      }
      return token;
    },
    session({ session, user, token }) {
      // Exactly one of `user` (database strategy) and `token` (jwt) is populated.
      if (session.user) {
        session.user.id = user?.id ?? token?.uid ?? session.user.id;
        session.user.role = (user as { role?: Role } | undefined)?.role ?? token?.role ?? "USER";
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

/** Whether the sign-in page should offer each route. Read by /signin. */
export const AUTH_METHODS = {
  discord: env.discordConfigured(),
  devOperator: DEV_AUTH,
};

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
 * Validate a return path so /signin can only bounce to an internal page: a
 * same-origin absolute path (no protocol-relative `//` or `/\`, no external URL)
 * and not /signin itself.
 */
export function safeInternalPath(p: string | null | undefined): string | null {
  if (!p || !p.startsWith("/") || p.startsWith("//") || p.startsWith("/\\") || p.startsWith("/signin")) return null;
  return p;
}

/** Require an authenticated user; redirect to sign-in (carrying a return path). */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) {
    const from = safeInternalPath((await headers()).get("x-pathname"));
    redirect(from ? `/signin?from=${encodeURIComponent(from)}` : "/signin");
  }
  return user;
}

/** Require ADMIN or the owner SUPER_ADMIN; redirect home otherwise. A PRODUCER is
 *  not one, so this is the wrong gate for anything a producer should reach. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (!isStationAdmin(user.role)) redirect("/");
  return user;
}

/** Require ANY studio access. Gates the /admin layout, where each page then gates
 *  its own area. */
export async function requireAnyAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (!canSeeAnyAdmin(user.role)) redirect("/");
  return user;
}

/**
 * Require READ access to a studio area; redirect home otherwise. Use at the top of
 * each admin PAGE.
 *
 * Never use this in a route handler. It fails by redirect, which a route handler
 * serves as a 307, so a denied CSV download follows the redirect and saves the
 * homepage HTML under the requested filename. Route handlers use apiGuard below.
 */
export async function requireArea(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user.role, area, "read")) redirect("/");
  return user;
}

/**
 * Assert WRITE access to a studio area inside a server action: the load-bearing
 * authz boundary, since hiding a form is only cosmetic. Re-reads the role from the
 * database rather than the request session and fails CLOSED by throwing, so a
 * demoted role crafting a direct POST is rejected mid-session.
 */
export async function requireWrite(area: Area): Promise<SessionUser> {
  const user = await requireUser();
  const fresh = await prisma.user.findUnique({ where: { id: user.id }, select: { role: true } });
  if (!fresh || !can(fresh.role, area, "write")) {
    throw new Error(`Forbidden: your role cannot modify ${area}.`);
  }
  return { ...user, role: fresh.role };
}

/**
 * The route-handler gate. Returns the user, or a Response to return verbatim:
 *
 *   const gate = await apiGuard("ops");
 *   if (gate instanceof Response) return gate;
 *
 * An explicit 401/403 is the point. requireArea would redirect, and a client that
 * follows a 307 writes the homepage into whatever file it was downloading.
 */
export async function apiGuard(area: Area, verb: Verb = "read"): Promise<SessionUser | Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });
  if (!can(user.role, area, verb)) return Response.json({ error: `Forbidden: ${verb} ${area}` }, { status: 403 });
  return user;
}
