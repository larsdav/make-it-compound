import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { invalidateFeatureFlagCache } from "@/lib/features";
import type { FeatureFlag } from "@/supabase/types";
import { toggleFeatureFlag, createFeatureFlag, deleteFeatureFlag } from "./actions";

export const metadata: Metadata = {
  title: "Admin · Feature flags",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

/**
 * Admin-only flag manager. Reads flags via the admin client directly (rather
 * than the lib/features cache) so the page always reflects the latest DB
 * state — the cache is invalidated on every write so other request paths
 * pick the change up within the 5-minute TTL.
 */
export default async function FeatureFlagsPage() {
  // Side-effect: make sure the next request path sees current data too.
  invalidateFeatureFlagCache();

  const admin = createAdminClient();
  const { data: flags } = await admin
    .from("feature_flags")
    .select("key, enabled, description, enabled_for_user_ids, created_at, updated_at")
    .order("key", { ascending: true })
    .returns<FeatureFlag[]>();

  return (
    <div className="max-w-5xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Feature flags</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
          Runtime toggles read at request time by <code>lib/features.ts</code>. Cached for up to 5 minutes
          per server instance; saves propagate within that window.
        </p>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden mb-10">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
            <tr>
              <th className="text-left px-6 py-3">Key</th>
              <th className="text-left px-6 py-3">Description</th>
              <th className="text-left px-6 py-3">Users</th>
              <th className="text-left px-6 py-3">Updated</th>
              <th className="text-right px-6 py-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {(flags ?? []).map((f) => (
              <tr key={f.key} className="border-t border-stone-100 dark:border-gray-800">
                <td className="px-6 py-4 font-mono text-xs text-brand-black dark:text-white">{f.key}</td>
                <td className="px-6 py-4 text-slate-600 dark:text-slate-300 max-w-md">{f.description ?? "—"}</td>
                <td className="px-6 py-4 text-slate-500 text-xs">
                  {f.enabled_for_user_ids.length === 0 ? "global only" : `${f.enabled_for_user_ids.length} allow-listed`}
                </td>
                <td className="px-6 py-4 text-slate-500 text-xs">{formatDateTime(f.updated_at)}</td>
                <td className="px-6 py-4 text-right">
                  <div className="inline-flex items-center gap-3">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${f.enabled ? "bg-emerald-100 text-emerald-700" : "bg-stone-200 text-slate-600 dark:bg-gray-800 dark:text-slate-400"}`}>
                      {f.enabled ? "ON" : "OFF"}
                    </span>
                    <form action={toggleFeatureFlag} className="inline">
                      <input type="hidden" name="key" value={f.key} />
                      <input type="hidden" name="enabled" value={String(!f.enabled)} />
                      <button
                        type="submit"
                        className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-brand-black text-white hover:bg-brand-black/85"
                      >
                        {f.enabled ? "Disable" : "Enable"}
                      </button>
                    </form>
                    <form action={deleteFeatureFlag} className="inline">
                      <input type="hidden" name="key" value={f.key} />
                      <button
                        type="submit"
                        className="text-xs text-slate-400 hover:text-rose-600"
                        title="Delete flag"
                      >
                        ✕
                      </button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
            {(flags ?? []).length === 0 && (
              <tr><td colSpan={5} className="px-6 py-8 text-center text-sm text-slate-500">No flags yet.</td></tr>
            )}
          </tbody>
        </table>
      </section>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-white mb-4">Add a new flag</h2>
        <form action={createFeatureFlag} className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Key
            <input
              required
              name="key"
              type="text"
              placeholder="my_feature_flag"
              className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm font-mono normal-case tracking-normal text-brand-black dark:text-white"
            />
          </label>
          <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider md:col-span-2">
            Description
            <input
              name="description"
              type="text"
              placeholder="What does this flag gate?"
              className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm normal-case tracking-normal text-brand-black dark:text-white"
            />
          </label>
          <label className="text-xs text-slate-500 inline-flex items-center gap-2 normal-case">
            <input name="enabled" type="checkbox" /> enabled on create
          </label>
          <div className="md:col-span-2 text-right">
            <button
              type="submit"
              className="text-sm font-semibold px-4 py-2 rounded-lg bg-brand-green text-white hover:bg-brand-green/85"
            >
              Create flag
            </button>
          </div>
        </form>
        <p className="text-xs text-slate-400 mt-4">
          Keys must be lowercase letters/digits/underscores, 3-64 chars, starting with a letter.
          Reference the flag in code via <code>isFeatureEnabled(&quot;key&quot;)</code> or <code>isFeatureEnabledFor(&quot;key&quot;, userId)</code>.
        </p>
      </section>
    </div>
  );
}
