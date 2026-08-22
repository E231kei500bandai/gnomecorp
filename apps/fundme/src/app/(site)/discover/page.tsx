import { redirect } from "next/navigation";

/** Discovery now lives on the home page. Redirect /discover (and any saved
 *  filter links) there, preserving category / q / sort. */
export default async function DiscoverPage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string; sort?: string }>;
}) {
  const sp = await searchParams;
  const qs = new URLSearchParams();
  if (sp.category) qs.set("category", sp.category);
  if (sp.q) qs.set("q", sp.q);
  if (sp.sort) qs.set("sort", sp.sort);
  const s = qs.toString();
  redirect(s ? `/?${s}` : "/");
}
