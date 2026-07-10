import type { Metadata } from "next";
import { getEnvAsync } from "@/lib/cf-context";
import PageHeader from "@/components/app/PageHeader";
import Badge from "@/components/ui/Badge";
import { reviewTestimonial } from "./actions";

export const metadata: Metadata = {
  title: "Admin · Testimonials",
  robots: { index: false, follow: false },
};

interface Row {
  id: string;
  quote: string;
  display_name: string;
  context_label: string | null;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  reviewed_at: string | null;
}

/**
 * Testimonial review queue (growth WS-11). Approve → the quote renders on the
 * homepage (NEXT_PUBLIC_SHOW_TESTIMONIALS + ≥3 approved). Reject on an
 * approved row = unpublish. Submissions arrive from /app/share-your-story.
 */
export default async function AdminTestimonialsPage() {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, quote, display_name, context_label, status, created_at, reviewed_at
       FROM testimonials
       ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
                created_at DESC
       LIMIT 200`,
    )
    .all<Row>();
  const rows = results ?? [];
  const approvedCount = rows.filter((r) => r.status === "approved").length;

  return (
    <div className="max-w-6xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <PageHeader
        eyebrow="Admin"
        title="Testimonials"
        description={
          <>
            {approvedCount} approved · the homepage section shows once there are 3+
            (and NEXT_PUBLIC_SHOW_TESTIMONIALS=true). Rejecting an approved story
            unpublishes it.
          </>
        }
      />

      {rows.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          No submissions yet — the Win-of-the-Week email links members to
          /app/share-your-story.
        </p>
      ) : (
        <div className="space-y-4">
          {rows.map((row) => (
            <div
              key={row.id}
              className="rounded-2xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-800 p-5"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm text-gray-700 dark:text-ink-50/85 leading-relaxed">
                    &ldquo;{row.quote}&rdquo;
                  </p>
                  <p className="mt-2 text-xs text-gray-500 dark:text-ink-50/60">
                    {row.display_name}
                    {row.context_label ? ` · ${row.context_label}` : ""} · submitted{" "}
                    {new Date(row.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </p>
                </div>
                <Badge variant={row.status === "approved" ? "green" : row.status === "pending" ? "gold" : "default"}>
                  {row.status}
                </Badge>
              </div>

              <div className="mt-4 flex gap-2">
                {row.status !== "approved" && (
                  <form action={reviewTestimonial.bind(null, row.id, "approved")}>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-brand-green dark:bg-pine-deep text-white hover:bg-pine transition-colors"
                    >
                      Approve
                    </button>
                  </form>
                )}
                {row.status !== "rejected" && (
                  <form action={reviewTestimonial.bind(null, row.id, "rejected")}>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl text-xs font-semibold border border-stone-200 dark:border-white/10 text-gray-600 dark:text-ink-50/70 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
                    >
                      {row.status === "approved" ? "Unpublish" : "Reject"}
                    </button>
                  </form>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
