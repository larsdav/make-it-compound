import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import MfaPanel from "../MfaPanel";
import SessionsPanel from "../SessionsPanel";
import PasswordPanel from "../PasswordPanel";
import { getActiveSessionsForCurrentUser } from "../sessions-actions";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Security",
  robots: { index: false, follow: false },
};

export default async function SecuritySettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <Link
        href="/app/settings"
        className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
      >
        <span aria-hidden="true">←</span>
        All settings
      </Link>
      <Card bordered className="p-6 space-y-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Security</h2>
        <Suspense fallback={<Skeleton />}>
          <MfaSection />
        </Suspense>
        <div className="border-t border-stone-100 dark:border-white/8 pt-6">
          {/* has_password is stamped by setPasswordAction / password-mode
              signup — it decides whether a change requires the current one. */}
          <PasswordPanel hasPassword={user.user_metadata?.has_password === true} />
        </div>
        <div className="border-t border-stone-100 dark:border-white/8 pt-6">
          <Suspense fallback={<Skeleton />}>
            <SessionsSection />
          </Suspense>
        </div>
      </Card>
    </div>
  );
}

async function MfaSection() {
  const supabase = await createClient();
  const [{ data: factors }, user] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.auth.getUser().then((r) => r.data.user),
  ]);
  const totpFactor = factors?.totp?.find((f) => f.status === "verified") ?? null;

  let unusedRecoveryCount = 0;
  if (totpFactor && user) {
    const env = await getEnvAsync();
    const { unusedRecoveryCodeCount } = await import("@/lib/mfa/recovery-codes");
    unusedRecoveryCount = await unusedRecoveryCodeCount(env.DB_CORE, user.id);
  }

  return (
    <MfaPanel
      enrolled={!!totpFactor}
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

function Skeleton() {
  return (
    <div className="animate-pulse" aria-busy="true">
      <div className="h-4 w-32 bg-stone-200 dark:bg-ink-700 rounded mb-3" />
      <div className="h-3 w-full bg-stone-200 dark:bg-ink-700 rounded mb-2" />
      <div className="h-10 w-40 bg-stone-200 dark:bg-ink-700 rounded mt-4" />
    </div>
  );
}
