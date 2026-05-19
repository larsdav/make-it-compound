import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import DeletionScheduledClient from "./DeletionScheduledClient";

export const metadata: Metadata = {
  title: "Deletion scheduled",
  robots: { index: false, follow: false },
};

export default async function DeletionScheduledPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT deletion_scheduled_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ deletion_scheduled_at: string | null }>();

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
