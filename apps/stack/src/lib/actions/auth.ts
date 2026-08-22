"use server";

import { signIn, signOut, safeInternalPath } from "@/lib/auth";

/** Start the Discord OAuth flow, returning the reader to where they were. */
export async function signInDiscordAction(formData: FormData): Promise<void> {
  const from = safeInternalPath(String(formData.get("from") ?? ""));
  await signIn("discord", { redirectTo: from ?? "/" });
}

export async function signOutAction(): Promise<void> {
  await signOut({ redirectTo: "/" });
}
