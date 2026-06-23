import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import Heading from "@/components/ui/Heading";
import CoachConnectForm from "./CoachConnectForm";
import DisconnectButton from "./DisconnectButton";

export const metadata: Metadata = {
  title: "Coach Connection",
  robots: { index: false, follow: false },
};

// Source-of-truth list of what a connected coach can see vs cannot see.
// Update this whenever the coach surface grows so the transparency page
// never lies to clients about access scope.
const ACCESS_ITEMS = [
  { label: "Budget Categories and Amounts", visible: true },
  { label: "Transaction History",            visible: true },
  { label: "Account Balances",                visible: true },
  { label: "Active Savings Goals + Progress", visible: true },
  { label: "Action items they assigned you",  visible: true },
  { label: "Your profile name",               visible: true },
  { label: "Their own private session notes (they write, they read — you don't see them either)", visible: true },
  { label: "Your email address",              visible: false },
  { label: "Payment or Billing Information",  visible: false },
  { label: "Login Activity / Device Sessions", visible: false },
  { label: "Anything they could change — coach access is fully read-only", visible: false },
];

function formatDateTime(iso: string, timeZone: string): string {
  // Log timestamps are stored UTC (schema default strftime(...'Z')). Render in
  // the viewer's own timezone so the transparency log shows times that match
  // their wall clock, with a short zone name to remove any ambiguity.
  // NB: dateStyle/timeStyle cannot be combined with explicit component
  // options like timeZoneName — doing so throws "TypeError: Invalid option"
  // (ECMA-402). Spell out the components so we can still show the zone name.
  return new Date(iso).toLocaleString("en-US", {
    year:         "numeric",
    month:        "short",
    day:          "numeric",
    hour:         "numeric",
    minute:       "2-digit",
    timeZone,
    timeZoneName: "short",
  });
}

export default async function CoachSettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  const connection = await env.DB_CORE
    .prepare(
      `SELECT id, coach_id, accepted_at, created_at FROM coach_connections
       WHERE customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      id: string;
      coach_id: string;
      accepted_at: string | null;
      created_at: string;
    }>();

  let coachName: string | null = null;
  let recentAccess: { id: string; action: string; created_at: string }[] = [];
  let lastAccess: string | null = null;

  // Viewer's own timezone — the log renders server-side on Workers (UTC), so
  // without this the client would see UTC times instead of their local clock.
  const viewerTz =
    (
      await env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>()
    )?.preferred_timezone ?? "UTC";

  if (connection) {
    const [coachProfile, logsRes] = await Promise.all([
      env.DB_CORE
        .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
        .bind(connection.coach_id)
        .first<{ full_name: string | null }>(),
      env.DB_CORE
        .prepare(
          `SELECT id, action, created_at FROM coach_access_log
           WHERE coach_id = ? AND customer_id = ?
           ORDER BY created_at DESC LIMIT 10`,
        )
        .bind(connection.coach_id, user.id)
        .all<{ id: string; action: string; created_at: string }>(),
    ]);
    coachName = coachProfile?.full_name ?? null;
    recentAccess = logsRes.results ?? [];
    lastAccess = recentAccess[0]?.created_at ?? null;
  }

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <Heading level={2}>Financial Coach</Heading>
      </div>

      {connection ? (
        <>
          {/* Current connection */}
          <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Connected Coach</p>
            <p className="text-lg font-bold text-brand-black dark:text-ink-50">{coachName ?? "(no name set)"}</p>
            <p className="text-xs text-gray-400 mt-1">
              Connected on {new Date(connection.accepted_at ?? connection.created_at).toLocaleDateString("en-US", { timeZone: viewerTz })}
              {lastAccess && ` · last viewed your data on ${formatDateTime(lastAccess, viewerTz)}`}
            </p>
            <div className="mt-5">
              <DisconnectButton />
              <p className="text-xs text-gray-400 mt-2">
                Your coach loses access immediately. Your data is kept — only the connection is severed.
              </p>
            </div>
          </div>

          {/* What they can see (Section 8 transparency) */}
          <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">What Your Coach Can See</h2>
            <ul className="space-y-1.5 text-sm">
              {ACCESS_ITEMS.map((item) => (
                <li key={item.label} className="flex items-center gap-2">
                  <span className={item.visible ? "text-emerald-600" : "text-rose-500"} aria-hidden="true">
                    {item.visible ? "✓" : "✗"}
                  </span>
                  <span className={item.visible ? "text-gray-600 dark:text-ink-50/80" : "text-gray-400 line-through"}>
                    {item.label}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-gray-400 mt-3 leading-relaxed">
              Your coach has <strong>read-only</strong> access — they cannot make any changes to your accounts, transactions, or budget.
            </p>
          </div>

          {/* Recent access log */}
          <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">Recent Coach Activity</h2>
            {recentAccess.length === 0 ? (
              <p className="text-sm text-gray-400">No activity yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {recentAccess.map((log) => (
                  <li key={log.id} className="flex justify-between text-gray-600 dark:text-ink-50/65">
                    <span>{log.action.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}</span>
                    <span className="text-xs text-gray-400">{formatDateTime(log.created_at, viewerTz)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : (
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-2">Connect with a Coach</h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-5">
            Working with a financial coach? Enter their connection code below. They&apos;ll get
            read-only access to your budget and transactions, so coaching sessions focus on
            decisions rather than data entry. You can disconnect at any time.
          </p>
          <CoachConnectForm />

          <div className="mt-5 pt-5 border-t border-stone-100 dark:border-white/8">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">What a Coach Can See</p>
            <ul className="space-y-1 text-xs">
              {ACCESS_ITEMS.map((item) => (
                <li key={item.label} className="flex items-center gap-2">
                  <span className={item.visible ? "text-emerald-600" : "text-rose-500"} aria-hidden="true">
                    {item.visible ? "✓" : "✗"}
                  </span>
                  <span className={item.visible ? "text-gray-600 dark:text-ink-50/80" : "text-gray-400 line-through"}>
                    {item.label}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
