import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import CoachConnectForm from "./CoachConnectForm";
import DisconnectButton from "./DisconnectButton";

export const metadata: Metadata = {
  title: "Coach connection",
  robots: { index: false, follow: false },
};

const ACCESS_ITEMS = [
  { label: "Budget categories and amounts", visible: true },
  { label: "Transaction history",            visible: true },
  { label: "Account balances",                visible: true },
  { label: "Your profile name",               visible: true },
  { label: "Your email address",              visible: false },
  { label: "Payment or billing information",  visible: false },
];

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export default async function CoachSettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Fetch via service role so we can resolve coach profile + the access log
  // even though the customer doesn't own those rows.
  const admin = createAdminClient();

  const { data: connection } = await admin
    .from("coach_connections")
    .select("id, coach_id, accepted_at, created_at")
    .eq("customer_id", user.id)
    .eq("status", "active")
    .maybeSingle();

  let coachName: string | null  = null;
  let recentAccess: { id: string; action: string; created_at: string }[] = [];
  let lastAccess: string | null  = null;

  if (connection) {
    const [{ data: coachProfile }, { data: logs }] = await Promise.all([
      admin.from("profiles").select("full_name").eq("id", connection.coach_id).maybeSingle(),
      admin.from("coach_access_log")
        .select("id, action, created_at")
        .eq("coach_id", connection.coach_id)
        .eq("customer_id", user.id)
        .order("created_at", { ascending: false })
        .limit(10),
    ]);
    coachName    = coachProfile?.full_name ?? null;
    recentAccess = logs ?? [];
    lastAccess   = recentAccess[0]?.created_at ?? null;
  }

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Financial coach</h1>
      </div>

      {connection ? (
        <>
          {/* Current connection */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Connected coach</p>
            <p className="text-lg font-bold text-brand-black dark:text-white">{coachName ?? "(no name set)"}</p>
            <p className="text-xs text-slate-400 mt-1">
              Connected on {new Date(connection.accepted_at ?? connection.created_at).toLocaleDateString()}
              {lastAccess && ` · last viewed your data on ${formatDateTime(lastAccess)}`}
            </p>
            <div className="mt-5">
              <DisconnectButton />
              <p className="text-xs text-slate-400 mt-2">
                Your coach loses access immediately. Your data is kept — only the connection is severed.
              </p>
            </div>
          </div>

          {/* What they can see (Section 8 transparency) */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">What your coach can see</h2>
            <ul className="space-y-1.5 text-sm">
              {ACCESS_ITEMS.map((item) => (
                <li key={item.label} className="flex items-center gap-2">
                  <span className={item.visible ? "text-emerald-600" : "text-rose-500"} aria-hidden="true">
                    {item.visible ? "✓" : "✗"}
                  </span>
                  <span className={item.visible ? "text-slate-600 dark:text-slate-300" : "text-slate-400 line-through"}>
                    {item.label}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-slate-400 mt-3 leading-relaxed">
              Your coach has <strong>read-only</strong> access — they cannot make any changes to your accounts, transactions, or budget.
            </p>
          </div>

          {/* Recent access log */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
            <h2 className="text-sm font-bold text-brand-black dark:text-white mb-3">Recent coach activity</h2>
            {recentAccess.length === 0 ? (
              <p className="text-sm text-slate-400">No activity yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {recentAccess.map((log) => (
                  <li key={log.id} className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>{log.action.replace(/_/g, " ")}</span>
                    <span className="text-xs text-slate-400">{formatDateTime(log.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
          <h2 className="text-sm font-bold text-brand-black dark:text-white mb-2">Connect with a coach</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed mb-5">
            Working with a financial coach? Enter their connection code below. They&apos;ll get
            read-only access to your budget and transactions, so coaching sessions focus on
            decisions rather than data entry. You can disconnect at any time.
          </p>
          <CoachConnectForm />

          <div className="mt-5 pt-5 border-t border-stone-100 dark:border-gray-800">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">What a coach can see</p>
            <ul className="space-y-1 text-xs">
              {ACCESS_ITEMS.map((item) => (
                <li key={item.label} className="flex items-center gap-2">
                  <span className={item.visible ? "text-emerald-600" : "text-rose-500"} aria-hidden="true">
                    {item.visible ? "✓" : "✗"}
                  </span>
                  <span className={item.visible ? "text-slate-600 dark:text-slate-300" : "text-slate-400 line-through"}>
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
