import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getCoachSubscriptionState, COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import { updateCoachProfile, toggleAcceptingClients } from "./actions";
import CoachAvatarUpload from "@/components/coach/CoachAvatarUpload";
import PublicSlugCard from "@/components/coach/PublicSlugCard";
import BrandingCard from "@/components/coach/BrandingCard";
import { getSlugForCoach } from "@/lib/coach/slug";
import { getBrandingForCoach } from "@/lib/coach/branding";

export const metadata: Metadata = {
  title: "Coach · settings",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function CoachSettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
  const [rawProfile, sub, publicSlug, branding] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT display_name, short_bio, bio, website, booking_url, specialties,
                is_accepting_clients, connection_code, client_limit, avatar_r2_key
         FROM coach_profiles WHERE id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        display_name: string;
        short_bio: string | null;
        bio: string | null;
        website: string | null;
        booking_url: string | null;
        specialties: string;
        is_accepting_clients: number;
        connection_code: string | null;
        client_limit: number;
        avatar_r2_key: string | null;
      }>(),
    getCoachSubscriptionState(user.id),
    getSlugForCoach(user.id).catch(() => null),
    getBrandingForCoach(user.id).catch(() => null),
  ]);
  const profile = rawProfile && {
    display_name: rawProfile.display_name,
    short_bio: rawProfile.short_bio,
    bio: rawProfile.bio,
    website: rawProfile.website,
    booking_url: rawProfile.booking_url,
    avatar_r2_key: rawProfile.avatar_r2_key,
    specialties: ((): string[] => {
      try { return JSON.parse(rawProfile.specialties) as string[]; } catch { return []; }
    })(),
    is_accepting_clients: rawProfile.is_accepting_clients === 1,
    connection_code: rawProfile.connection_code,
    client_limit: rawProfile.client_limit,
  };

  return (
    <div className="max-w-3xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Settings</h1>
      </header>

      {/* Directory Photo */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-1">Directory Photo</h2>
        <p className="text-xs text-slate-500 mb-4 leading-relaxed">
          Shown on your card in <code>/app/find-a-coach</code>. Headshot, well-lit, square-cropped.
        </p>
        <CoachAvatarUpload
          currentKey={profile?.avatar_r2_key ?? null}
          displayName={profile?.display_name ?? ""}
        />
      </section>

      {/* Profile */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-4">Profile</h2>
        <p className="text-xs text-slate-500 mb-4 leading-relaxed">
          These fields power your card in the in-app coach directory at <code>/app/find-a-coach</code>.
          A short bio + booking URL are what turn a directory listing into a booked intro call.
        </p>
        <form action={updateCoachProfile} className="space-y-4">
          <Field label="Display name" name="displayName" defaultValue={profile?.display_name ?? ""} required />
          <Field label="Website"      name="website"     defaultValue={profile?.website ?? ""} />
          <Field
            label="Booking URL (Calendly, Cal.com, etc.)"
            name="bookingUrl"
            defaultValue={profile?.booking_url ?? ""}
          />
          <Field
            label="Specialties (comma separated, max 12)"
            name="specialties"
            defaultValue={(profile?.specialties ?? []).join(", ")}
          />
          <label className="block">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Short bio (200 chars · directory card)</span>
            <textarea
              name="shortBio"
              rows={3}
              defaultValue={profile?.short_bio ?? ""}
              maxLength={200}
              className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2.5 text-sm"
              placeholder="A one-line pitch a stranger reads before deciding to book."
            />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Long bio (4000 chars · full profile)</span>
            <textarea
              name="bio"
              rows={5}
              defaultValue={profile?.bio ?? ""}
              maxLength={4000}
              className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2.5 text-sm"
            />
          </label>
          <div className="text-right">
            <button type="submit" className="px-4 py-2 rounded-lg bg-brand-green text-white font-semibold text-sm hover:bg-brand-green/85">
              Save profile
            </button>
          </div>
        </form>
      </section>

      {/* Public slug — /c/<slug> landing page for one-click client acquisition */}
      <div className="mb-6">
        <PublicSlugCard initialSlug={publicSlug} siteUrl={siteUrl} />
      </div>

      {/* White-label branding (Pro tier) */}
      <div className="mb-6">
        <BrandingCard
          isPro={sub.hasActive && sub.plan === "pro"}
          initialColor={branding?.brandColor ?? null}
          initialTagline={branding?.brandTagline ?? null}
        />
      </div>

      {/* Connection code */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Your Coach Code</h2>
        <p className="text-xs text-slate-500 mb-3">Clients enter this code in their settings to connect with you.</p>
        <code className="block px-3 py-2 bg-stone-100 dark:bg-gray-800 rounded font-mono text-brand-green text-base">
          {profile?.connection_code ?? "—"}
        </code>
      </section>

      {/* Accepting toggle */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Accepting New Clients?</h2>
        <p className="text-xs text-slate-500 mb-3">When off, your coach code stops accepting new connections.</p>
        <form action={toggleAcceptingClients}>
          <input type="hidden" name="accepting" value={String(!(profile?.is_accepting_clients ?? false))} />
          <button
            type="submit"
            className={`px-4 py-2 rounded-lg font-semibold text-sm ${
              profile?.is_accepting_clients
                ? "bg-rose-600 text-white hover:bg-rose-700"
                : "bg-brand-green text-white hover:bg-brand-green/85"
            }`}
          >
            {profile?.is_accepting_clients ? "Stop accepting new clients" : "Resume accepting clients"}
          </button>
        </form>
      </section>

      {/* Subscription */}
      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Subscription &amp; billing</h2>
        {sub.hasActive && sub.plan ? (
          <p className="text-sm text-slate-600 mb-3">
            On the <strong>{COACH_PLAN_DISPLAY[sub.plan].name}</strong> plan ({COACH_PLAN_DISPLAY[sub.plan].clients}).{" "}
            Status: <span className="font-mono">{sub.status}</span>.
          </p>
        ) : (
          <p className="text-sm text-slate-600 mb-3">No active coach plan.</p>
        )}
        <Link href="/coach/settings/billing" className="inline-block text-sm font-semibold text-brand-green underline">
          Manage billing →
        </Link>
      </section>
    </div>
  );
}

function Field(props: { label: string; name: string; defaultValue?: string; required?: boolean }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">{props.label}</span>
      <input
        name={props.name}
        type="text"
        defaultValue={props.defaultValue}
        required={props.required}
        className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2.5 text-sm"
      />
    </label>
  );
}
