import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import CoachDirectory from "./CoachDirectory";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { r2Url } from "@/lib/r2-public-url";

export const metadata: Metadata = {
  title:  "Find a Coach",
  robots: { index: false, follow: false },
};

interface CoachRow {
  id:                   string;
  display_name:         string;
  short_bio:            string | null;
  bio:                  string | null;
  specialties:          string;
  booking_url:          string | null;
  avatar_r2_key:        string | null;
  created_at:           string;
}

function splitName(displayName: string): { firstName: string; lastInitial: string } {
  const parts = displayName.trim().split(/\s+/);
  return {
    firstName:   parts[0] ?? displayName,
    lastInitial: parts.length > 1 ? (parts[parts.length - 1]?.[0]?.toUpperCase() ?? "") : "",
  };
}

export default async function FindACoachPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, display_name, short_bio, bio, specialties,
              booking_url, avatar_r2_key, created_at
       FROM coach_profiles
       WHERE application_status = 'approved' AND is_accepting_clients = 1
       ORDER BY created_at DESC
       LIMIT 30`,
    )
    .all<CoachRow>();

  const coaches = (results ?? []).map((c) => {
    const { firstName, lastInitial } = splitName(c.display_name);
    let specialties: string[] = [];
    try { specialties = JSON.parse(c.specialties); } catch { /* keep [] */ }
    const bio = (c.short_bio ?? c.bio ?? "").slice(0, 200);
    return {
      id:          c.id,
      firstName,
      lastInitial,
      bio,
      specialties,
      bookingUrl:  c.booking_url ?? "",
      avatarUrl:   c.avatar_r2_key ? r2Url(c.avatar_r2_key) : null,
    };
  });

  // Collect specialty filter chips from union of all coaches.
  const allSpecialties = Array.from(
    new Set(coaches.flatMap((c) => c.specialties)),
  ).sort();

  return (
    <PageShell width="standard">
      <PageHeader
        eyebrow="Account"
        title="Find a Coach"
        description="A coach can see your budget, help you set goals, and meet with you regularly. Each coach sets their own pricing and availability."
      />

      <CoachDirectory initialCoaches={coaches} specialties={allSpecialties} />
    </PageShell>
  );
}
