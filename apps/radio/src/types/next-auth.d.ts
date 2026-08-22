import type { Role } from "@/generated/prisma/enums";
import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: Role;
    } & DefaultSession["user"];
  }
}

/**
 * The local no-secrets operator signs in through a Credentials provider, which
 * Auth.js only supports on JWT sessions, so the token carries id and role too.
 *
 * Augment @auth/core/jwt, not next-auth/jwt. The latter is a bare `export *`
 * re-export with no JWT declaration of its own, so augmenting it declares a second
 * unrelated interface instead of merging, and the callback's `token` stays typed
 * `Record<string, unknown>`.
 */
declare module "@auth/core/jwt" {
  interface JWT {
    uid?: string;
    role?: Role;
  }
}
