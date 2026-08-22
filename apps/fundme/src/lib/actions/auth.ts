"use server";

import { signIn, signOut } from "@/lib/auth";

export async function signInDiscordAction(): Promise<void> {
  await signIn("discord", { redirectTo: "/" });
}

export async function signOutAction(): Promise<void> {
  await signOut({ redirectTo: "/" });
}
