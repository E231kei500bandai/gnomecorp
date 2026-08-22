import { redirect } from "next/navigation";

/** Publication identity editing moved into the office (Phase 6D); old links land there. */
export default async function EditPublicationPage({ params }: { params: Promise<{ pub: string }> }) {
  const { pub } = await params;
  redirect(`/dashboard/${pub}/settings`);
}
