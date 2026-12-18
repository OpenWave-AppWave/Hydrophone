import { redirect } from "next/navigation";
import { requireMember } from "@/lib/session";

/** No index of its own: the first section. */
export default async function SettingsPage() {
  await requireMember();
  redirect("/settings/fields");
}
