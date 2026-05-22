import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { createClient } from "@/lib/auth/server";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import SettingsForm from "./SettingsForm";
import AvatarUpload from "@/components/app/AvatarUpload";
import MfaPanel from "./MfaPanel";
import SessionsPanel from "./SessionsPanel";
import { getActiveSessionsForCurrentUser } from "./sessions-actions";
import DeleteAccountPanel from "./DeleteAccountPanel";
import DataExportPanel from "./DataExportPanel";
import NotificationPrefsPanel from "./NotificationPrefsPanel";
import { HouseholdSharePanel } from "./HouseholdSharePanel";
import { HouseholdMembersPanel } from "./HouseholdMembersPanel";
import { MAX_ACTIVE_LINKS_PER_USER } from "@/lib/household-share";
import { getUserHousehold, getHouseholdMembers } from "@/lib/household";
import type { NotificationPrefs } from "./notification-prefs-actions";

export const metadata: Metadata = {
  title: "Settings",
  robots: { index: false, follow: false },
};

export default async function SettingsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");
  const env = await getEnvAsync();
  const nowIso = new Date().toISOString();

  type ExportRow = {
    id: string;
    format: "json" | "csv";
    status: string;
    requested_at: string;
    completed_at: string | null;
  };

  type ShareLinkRow = {
    id: string;
    label: string | null;
    expires_at: string;
    created_at: string;
    last_viewed_at: string | null;
  };

  // No more mfa.listFactors() inline — that Supabase HTTP call alone added
  // 2-5 seconds. Moved to <MfaSection /> which streams via Suspense.
  const [profileRaw, recentExportsRes, shareLinksRes, householdRow] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT full_name, household_size, monthly_income_cents, notification_prefs, avatar_r2_key
         FROM profiles WHERE id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        full_name: string | null;
        household_size: number | null;
        monthly_income_cents: number | null;
        notification_prefs: string;
        avatar_r2_key: string | null;
      }>(),
    env.DB_CORE
      .prepare(
        `SELECT id, format, status, requested_at, completed_at
         FROM data_exports WHERE user_id = ?
         ORDER BY requested_at DESC LIMIT 5`,
      )
      .bind(user.id)
      .all<ExportRow>(),
    env.DB_CORE
      .prepare(
        `SELECT id, label, expires_at, created_at, last_viewed_at
         FROM household_share_links
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .bind(user.id, nowIso)
      .all<ShareLinkRow>(),
    getUserHousehold(user.id, env),
  ]);

  const householdMembers = householdRow
    ? await getHouseholdMembers(householdRow.id, env)
    : [];

  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
  const shareLinks = (shareLinksRes.results ?? []).map((r) => ({
    id:           r.id,
    label:        r.label,
    expiresAt:    r.expires_at,
    createdAt:    r.created_at,
    lastViewedAt: r.last_viewed_at,
    url:          `${origin}/share/${r.id}`,
  }));

  const profile = profileRaw && {
    full_name: profileRaw.full_name,
    household_size: profileRaw.household_size,
    monthly_income_cents: profileRaw.monthly_income_cents,
    notification_prefs: ((): unknown => {
      try { return JSON.parse(profileRaw.notification_prefs); } catch { return {}; }
    })(),
  };
  const recentExports = recentExportsRes.results ?? [];

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Account settings</h1>
      </div>

      {/* Profile */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-5">Profile</h2>
        <div className="mb-5 pb-5 border-b border-stone-100 dark:border-gray-800">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-2">Picture</p>
          <AvatarUpload
            currentAvatarKey={profileRaw?.avatar_r2_key ?? null}
            email={user?.email ?? ""}
            fullName={profile?.full_name ?? null}
          />
        </div>
        <div className="mb-5 pb-5 border-b border-stone-100 dark:border-gray-800">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-1">Email</p>
          <p className="text-sm text-brand-black dark:text-white">{user?.email}</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">Email cannot be changed here. Contact your coach to update it.</p>
        </div>
        <SettingsForm
          fullName={profile?.full_name ?? null}
          householdSize={profile?.household_size ?? null}
          monthlyIncomeCents={profile?.monthly_income_cents ?? null}
          email={user?.email ?? ""}
        />
      </div>

      {/* Categories */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Categories</h2>
          <a href="/app/settings/categories" className="text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors">
            Manage →
          </a>
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">Create, edit, or archive the categories used for your budget and transactions.</p>
      </div>

      {/* Auto-categorization rules */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Auto-categorization rules</h2>
          <a href="/app/settings/rules" className="text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors">
            Manage →
          </a>
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">Set rules to automatically assign categories to transactions based on merchant name.</p>
      </div>

      {/* Notifications */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Notifications</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
          Choose what lands in your inbox and in the bell. Toggles save instantly.
        </p>
        <NotificationPrefsPanel initial={resolveInitialPrefs(profile?.notification_prefs)} />
      </div>

      {/* Security — MFA factor lookup is a Supabase HTTP call. Stream it
          via Suspense so the rest of the page renders immediately and this
          section fills in 200-500ms later. */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6 space-y-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white">Security</h2>
        <Suspense fallback={<MfaSkeleton />}>
          <MfaSection />
        </Suspense>
        <div className="border-t border-stone-100 dark:border-gray-800 pt-6">
          <Suspense fallback={<MfaSkeleton />}>
            <SessionsSection />
          </Suspense>
        </div>
      </div>

      {/* Household members — invite partner for shared financial view */}
      <HouseholdMembersPanel
        currentUserId={user.id}
        isOwner={!householdRow || householdRow.owner_id === user.id}
        members={householdMembers}
      />

      {/* Household share links — read-only link for a browser-based peek */}
      <HouseholdSharePanel initialLinks={shareLinks} maxLinks={MAX_ACTIVE_LINKS_PER_USER} />

      {/* Financial coach */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Financial coach</h2>
          <a href="/app/settings/coach" className="text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors">
            Manage →
          </a>
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">Connect or disconnect a financial coach who can see your budget and transactions (read-only).</p>
      </div>

      {/* Billing */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Billing &amp; subscription</h2>
          <a href="/app/settings/billing" className="text-xs font-semibold text-brand-green hover:text-brand-green/80 transition-colors">
            Manage →
          </a>
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">View your plan, update your payment method, or cancel.</p>
      </div>

      {/* Data export */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Export your data</h2>
        <DataExportPanel email={user?.email ?? ""} recentExports={recentExports} />
      </div>

      {/* Data & privacy / Account deletion */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Data & privacy</h2>
        <DeleteAccountPanel />
      </div>
    </div>
  );
}

/**
 * profiles.notification_prefs is a JSONB blob that may be empty, missing
 * keys, or hold forward-compat fields we don't know about yet. Narrow to
 * the recognised channels with sensible defaults (opt-out model — every
 * channel starts subscribed).
 */
function resolveInitialPrefs(raw: unknown): NotificationPrefs {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    newsletter:      obj.newsletter      !== false,
    product_updates: obj.product_updates !== false,
    inapp_plaid:     obj.inapp_plaid     !== false,
    inapp_activity:  obj.inapp_activity  !== false,
  };
}

async function MfaSection() {
  const supabase = await createClient();
  const [{ data: factors }, user] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.auth.getUser().then((r) => r.data.user),
  ]);
  const totpFactor = factors?.totp?.find((f) => f.status === "verified") ?? null;

  // Count unused recovery codes so the panel can flag low-stock + show
  // the regenerate CTA. Only meaningful when MFA is actually enrolled.
  let unusedRecoveryCount = 0;
  if (totpFactor && user) {
    const env = await getEnvAsync();
    const { unusedRecoveryCodeCount } = await import("@/lib/mfa/recovery-codes");
    unusedRecoveryCount = await unusedRecoveryCodeCount(env.DB_CORE, user.id);
  }

  return (
    <MfaPanel
      enrolled={!!totpFactor}
      factorId={totpFactor?.id ?? null}
      unusedRecoveryCount={unusedRecoveryCount}
    />
  );
}

async function SessionsSection() {
  const sessions = await getActiveSessionsForCurrentUser();
  return (
    <SessionsPanel
      sessions={sessions.map((s) => ({
        id:             s.id,
        device_label:   s.device_label,
        ip:             s.ip,
        last_active_at: s.last_active_at,
        created_at:     s.created_at,
        isCurrent:      s.isCurrent,
      }))}
    />
  );
}

function MfaSkeleton() {
  return (
    <div className="animate-pulse" aria-busy="true">
      <div className="h-4 w-32 bg-stone-200 dark:bg-gray-700 rounded mb-3" />
      <div className="h-3 w-full bg-stone-200 dark:bg-gray-700 rounded mb-2" />
      <div className="h-10 w-40 bg-stone-200 dark:bg-gray-700 rounded mt-4" />
    </div>
  );
}
