"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import { auditAction } from "@/lib/audit";

async function assertAdmin(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const env = await getEnvAsync();
  if (!(await isPlatformAdmin(user, env))) throw new Error("Unauthorized");

  return user.id;
}

/**
 * Approve / reject a submitted testimonial (growth WS-11). Approved rows
 * render on the marketing homepage TestimonialsSection (behind the
 * NEXT_PUBLIC_SHOW_TESTIMONIALS master flag, ≥3 approved required).
 * Rejecting a previously-approved row is the unpublish path.
 */
export async function reviewTestimonial(
  id: string,
  decision: "approved" | "rejected",
): Promise<void> {
  // Void return — this runs as a bound <form action> in the admin RSC page.
  let adminId: string;
  try {
    adminId = await assertAdmin();
  } catch {
    return;
  }
  if (decision !== "approved" && decision !== "rejected") return;

  const env = await getEnvAsync();
  await env.DB_CORE
    .prepare(
      `UPDATE testimonials SET
         status      = ?,
         reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`,
    )
    .bind(decision, id)
    .run();

  await auditAction({
    userId:       adminId,
    action:       "admin.testimonial.reviewed",
    resourceType: "testimonial",
    resourceId:   id,
    success:      true,
    metadata:     { decision },
  });

  revalidatePath("/admin/testimonials");
  // Bust the homepage's Next cache so the section reflects the change on the
  // next origin render (the CF edge cache ages out on its own TTL).
  revalidatePath("/");
}
