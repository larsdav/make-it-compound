import type { Metadata } from "next";
import { fetchSearchAnalytics, type SearchQueryRow } from "@/lib/admin/search-analytics";
import PageHeader from "@/components/app/PageHeader";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Admin · Search Analytics",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Founder-facing view of the marketing site's content-search + blog-answer
 * usage (lib/analytics/metric.ts's `marketing.content_search` /
 * `marketing.blog_answer` counters, read via the Analytics Engine SQL API —
 * see lib/admin/search-analytics.ts). Zero-result queries are the content
 * gap signal: what visitors are looking for that the site doesn't answer.
 *
 * Mirrors the orphaned-items / engagement pages' structure — no PageShell,
 * the (admin) layout already gates access.
 */
export default async function SearchAnalyticsPage() {
  const data = await fetchSearchAnalytics();

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <PageHeader
        eyebrow="Admin"
        title="Search Analytics"
        description="What visitors search for on the marketing site, and where the site comes up empty. Zero-result queries are content gaps — topics worth a blog post or resource page."
      />

      {!data ? (
        <Card bordered className="p-6">
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Search analytics isn&rsquo;t configured. Set <code className="text-xs bg-stone-100 dark:bg-ink-750 px-1 py-0.5 rounded">ANALYTICS_SQL_TOKEN</code> (a
            Cloudflare API token scoped to Account Analytics: Read) on the main worker to enable this page.
          </p>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
            <Stat label="Searches (30d)" value={sum(data.topQueries)} />
            <Stat label="Zero-Result Searches (30d)" value={sum(data.zeroResultQueries)} />
            <Stat
              label="Blog-Answer Rate (30d)"
              value={data.blogAnswers.answeredRatePct !== null ? `${data.blogAnswers.answeredRatePct}%` : "—"}
              sub={`${data.blogAnswers.answered.toLocaleString()} of ${data.blogAnswers.total.toLocaleString()} questions answered`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
            <QueryTable
              title="Top Searches"
              description="Highest-volume content-search queries, last 30 days."
              rows={data.topQueries}
              emptyLabel="No searches recorded in this window."
            />
            <QueryTable
              title="Zero-Result Searches"
              description="Searches that returned nothing — the content gap list."
              rows={data.zeroResultQueries}
              emptyLabel="No zero-result searches in this window — nice."
            />
          </div>

          <p className="text-xs text-gray-400">
            Generated {new Date(data.generatedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })} ·
            cached up to 5 minutes.
          </p>
        </>
      )}
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────

function sum(rows: SearchQueryRow[]): number {
  return rows.reduce((acc, r) => acc + r.count, 0);
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <Card className="p-5">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
      <p className="text-2xl font-bold text-brand-black dark:text-ink-50">
        {typeof value === "number" ? value.toLocaleString() : value}
      </p>
      {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
    </Card>
  );
}

function QueryTable({
  title,
  description,
  rows,
  emptyLabel,
}: {
  title: string;
  description: string;
  rows: SearchQueryRow[];
  emptyLabel: string;
}) {
  return (
    <Card className="overflow-hidden">
      <div className="px-6 py-4 border-b border-stone-100 dark:border-white/8">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">{title}</h2>
        <p className="text-xs text-gray-400 mt-0.5">{description}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[320px] text-sm">
          <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase tracking-wider text-gray-500">
            <tr>
              <th className="text-left px-6 py-3">Query</th>
              <th className="text-right px-6 py-3">Count</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.query} className="border-t border-stone-100 dark:border-white/8">
                <td className="px-6 py-3 text-brand-black dark:text-ink-50 break-words max-w-xs">{r.query}</td>
                <td className="px-6 py-3 text-right text-gray-500 dark:text-ink-50/65 font-medium">
                  {r.count.toLocaleString()}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={2} className="px-6 py-8 text-center text-sm text-gray-500">
                  {emptyLabel}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
