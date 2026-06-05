import type { Metadata } from "next";
import Link from "next/link";
import { getEnvAsync } from "@/lib/cf-context";
import { allLedgerShards } from "@/lib/db/ledger";
import { fmtCents } from "@/lib/format";
import SyncButton from "./SyncButton";

export const metadata: Metadata = {
  title: "Admin · Recurring streams",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

interface StreamRow {
  user_id:              string;
  stream_type:         "inflow" | "outflow";
  merchant_name:        string | null;
  description:          string;
  status:               string;
  frequency:            string;
  average_amount_cents: number;
  last_amount_cents:    number;
  pfc_primary:          string | null;
  pfc_detailed:         string | null;
  merchant_entity_id:   string | null;
  first_date:           string | null;
  last_date:            string | null;
  updated_at:           string;
}


function statusBadge(status: string): { label: string; cls: string } {
  switch (status) {
    case "MATURE":
      return { label: "Mature", cls: "text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30" };
    case "EARLY_DETECTION":
      return { label: "Early", cls: "text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40" };
    case "TOMBSTONED":
      return { label: "Ended", cls: "text-slate-500 dark:text-slate-400 bg-stone-100 dark:bg-gray-800" };
    default:
      return { label: status || "Unknown", cls: "text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30" };
  }
}

/**
 * Debug view of Plaid recurring streams (compound-ledger.recurring_streams)
 * across all users. Read-only — useful during rollout to eyeball what
 * Plaid's /transactions/recurring/get is detecting (status, frequency,
 * amounts, PFC category, resolved entity id) and compare against our
 * heuristic. Streams populate from the RECURRING_TRANSACTIONS webhook,
 * at initial link, and via POST /api/plaid/recurring/sync.
 */
export default async function RecurringStreamsPage() {
  const env = await getEnvAsync();

  // Cross-user debug view — recurring_streams spans every user, so query each
  // ledger shard (one today), then merge + re-sort + cap to the global top 500.
  const shardResults = await Promise.all(
    allLedgerShards(env).map((ledger) =>
      ledger
        .prepare(
          `SELECT user_id, stream_type, merchant_name, description, status, frequency,
                  average_amount_cents, last_amount_cents, pfc_primary, pfc_detailed,
                  merchant_entity_id, first_date, last_date, updated_at
           FROM recurring_streams
           ORDER BY updated_at DESC
           LIMIT 500`,
        )
        .all<StreamRow>(),
    ),
  );

  const streams = shardResults
    .flatMap((r) => r.results ?? [])
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 500);
  const counts = {
    total:   streams.length,
    mature:  streams.filter((s) => s.status === "MATURE").length,
    early:   streams.filter((s) => s.status === "EARLY_DETECTION").length,
    ended:   streams.filter((s) => s.status === "TOMBSTONED").length,
    withEnt: streams.filter((s) => s.merchant_entity_id).length,
  };

  // ── Plaid coverage sample ───────────────────────────────────────────────
  // "Of the recurring bills we show users, what share is backed by a Plaid
  // stream?" — the signal for deciding when Plaid can replace the heuristic.
  // computeAllRecurring already runs the matching and stamps `plaidStatus`,
  // so we just tally. It's a 6-month scan per user, so cap the sample hard.
  const SAMPLE_CAP = 15;
  const sampledUsers = Array.from(new Set(streams.map((s) => s.user_id))).slice(0, SAMPLE_CAP);
  let sampleBills = 0;
  let sampleBacked = 0;
  for (const uid of sampledUsers) {
    try {
      const { computeAllRecurring } = await import("@/lib/recurring");
      const bills = await computeAllRecurring(uid, env);
      sampleBills  += bills.length;
      sampleBacked += bills.filter((b) => b.plaidStatus !== null).length;
    } catch {
      // One user's compute failing shouldn't blank the whole page.
    }
  }
  const coveragePct = sampleBills > 0 ? Math.round((sampleBacked / sampleBills) * 100) : null;

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Admin</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Recurring streams</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 max-w-3xl">
          Plaid-detected recurring streams across all users (most recently updated first, capped at 500).
          Read-only debug view for the Recurring Transactions rollout — compares Plaid&apos;s detection
          against our heuristic. {counts.total} shown · {counts.mature} mature · {counts.early} early ·
          {" "}{counts.ended} ended · {counts.withEnt} with entity id.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="rounded-xl bg-stone-50 dark:bg-gray-800 px-4 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Plaid coverage (sample)</p>
            <p className="text-2xl font-bold text-brand-black dark:text-white">
              {coveragePct === null ? "—" : `${coveragePct}%`}
            </p>
            <p className="text-[11px] text-slate-500">
              {sampleBacked}/{sampleBills} bills Plaid-backed · {sampledUsers.length} user{sampledUsers.length === 1 ? "" : "s"} sampled
            </p>
            <p className="text-[10px] text-slate-400 mt-1 max-w-xs">
              Share of recurring bills with a matching Plaid stream. When this is reliably high,
              the heuristic can defer to Plaid for stream-backed accounts.
            </p>
          </div>
          <SyncButton />
        </div>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-sm">
            <thead className="bg-stone-50 dark:bg-gray-800 text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="text-left px-4 py-3">User</th>
                <th className="text-left px-4 py-3">Type</th>
                <th className="text-left px-4 py-3">Merchant</th>
                <th className="text-left px-4 py-3">Status</th>
                <th className="text-left px-4 py-3">Frequency</th>
                <th className="text-right px-4 py-3">Last / Avg</th>
                <th className="text-left px-4 py-3">PFC</th>
                <th className="text-left px-4 py-3">Entity</th>
                <th className="text-left px-4 py-3">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {streams.map((s, i) => {
                const badge = statusBadge(s.status);
                return (
                  <tr key={`${s.user_id}-${i}`} className="border-t border-stone-100 dark:border-gray-800">
                    <td className="px-4 py-3">
                      <Link href={`/admin/users/${s.user_id}`} className="font-mono text-xs text-brand-green hover:underline">
                        {s.user_id.slice(0, 8)}…
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{s.stream_type}</td>
                    <td className="px-4 py-3 text-brand-black dark:text-white font-medium">
                      {(s.merchant_name && s.merchant_name.trim()) || s.description}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{s.frequency}</td>
                    <td className="px-4 py-3 text-right text-brand-black dark:text-white">
                      {fmtCents(s.last_amount_cents)}
                      <span className="text-slate-400 text-xs"> / {fmtCents(s.average_amount_cents)}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500" title={s.pfc_detailed ?? ""}>
                      {s.pfc_primary ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-xs font-mono text-slate-400">
                      {s.merchant_entity_id ? `${s.merchant_entity_id.slice(0, 8)}…` : "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{s.last_date ?? "—"}</td>
                  </tr>
                );
              })}
              {streams.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-6 py-10 text-center text-sm text-slate-500">
                    No recurring streams yet. They populate from the RECURRING_TRANSACTIONS webhook,
                    at initial link, or via POST /api/plaid/recurring/sync.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
