"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";

/**
 * Manual "Refresh" on the unified view. Balances are fetched live on render, so
 * this just re-renders the page (which re-reads every site live).
 */
export async function refreshBalancesAction(): Promise<void> {
  await requireUser();
  revalidatePath("/");
}
