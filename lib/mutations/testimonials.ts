/**
 * Shared SQL helper for member testimonials (growth plan WS-11).
 *
 * The web Server Action (app/(app)/app/share-your-story/actions.ts) and the
 * REST mirror (POST /api/testimonials) both call dbSubmitTestimonial — single
 * writer, no drift. Review (approve/reject) lives in the admin actions
 * (app/(admin)/admin/testimonials/actions.ts); approved rows render on the
 * marketing homepage.
 */

import type { D1Queryable } from "@/lib/db/server-session";

export type SubmitTestimonialResult = "submitted" | "locked";

/**
 * Upsert the caller's single testimonial (UNIQUE(user_id), migration 0121).
 * Resubmission replaces a pending or rejected row and re-enters review
 * (status back to 'pending'); an APPROVED row is locked from the user side
 * (the upsert's WHERE makes it a no-op → "locked") so a published quote can't
 * be silently rewritten — the admin queue unpublishes first.
 */
export async function dbSubmitTestimonial(
  db: D1Queryable,
  userId: string,
  data: { quote: string; displayName: string; contextLabel: string | null },
): Promise<SubmitTestimonialResult> {
  const res = await db
    .prepare(
      `INSERT INTO testimonials (id, user_id, quote, display_name, context_label)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         quote         = excluded.quote,
         display_name  = excluded.display_name,
         context_label = excluded.context_label,
         status        = 'pending',
         reviewed_at   = NULL,
         created_at    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE testimonials.status != 'approved'`,
    )
    .bind(crypto.randomUUID(), userId, data.quote, data.displayName, data.contextLabel)
    .run();
  return (res.meta?.changes ?? 0) > 0 ? "submitted" : "locked";
}
