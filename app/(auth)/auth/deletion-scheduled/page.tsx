import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import DeletionScheduledClient from "./DeletionScheduledClient";

export const metadata: Metadata = {
  title: "Deletion scheduled",
  robots: { index: false, follow: false },
};

export default async function DeletionScheduledPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const { data: profile } = await supabase
    .from("profiles")
    .select("deletion_scheduled_at")
    .eq("id", user.id)
    .single();

  // No scheduled deletion → nothing to show. Send them home.
  if (!profile?.deletion_scheduled_at) redirect("/app");

  // Server component — no re-render concerns; Date.now() and toLocaleDateString are fine.
  /* eslint-disable react-hooks/purity */
  const deadline      = new Date(profile.deletion_scheduled_at);
  const daysLeft      = Math.max(1, Math.ceil((deadline.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
  const formattedDate = deadline.toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });
  /* eslint-enable react-hooks/purity */

  return (
    <div className="min-h-screen flex items-center justify-center bg-stone-50 dark:bg-gray-950 px-6 py-12">
      <DeletionScheduledClient
        email={user.email ?? ""}
        scheduledAt={profile.deletion_scheduled_at}
        daysLeft={daysLeft}
        formattedDate={formattedDate}
      />
    </div>
  );
}
