import { redirect } from "next/navigation";

/** The reader hub moved to /library. */
export default function SubscriptionsRedirect() {
  redirect("/library");
}
