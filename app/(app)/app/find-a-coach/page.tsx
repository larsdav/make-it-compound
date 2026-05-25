import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import CoachDirectory from "./CoachDirectory";

export const metadata: Metadata = {
  title:  "Find a coach",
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
  if (!user) redirect("/auth/sign-in");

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
      avatarUrl:   c.avatar_r2_key ? `/api/r2/${encodeURIComponent(c.avatar_r2_key)}` : null,
    };
  });

  // Collect specialty filter chips from union of all coaches.
  const allSpecialties = Array.from(
    new Set(coaches.flatMap((c) => c.specialties)),
  ).sort();

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-6">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Coaches</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Find a coach</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-lg">
          A coach can see your budget, help you set goals, and meet with you regularly.
          Each coach sets their own pricing and availability.
        </p>
      </div>

      <CoachDirectory initialCoaches={coaches} specialties={allSpecialties} />
    </div>
  );
}
