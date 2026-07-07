"use server";

import { revalidatePath } from "next/cache";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { testimonialSubmitSchema } from "@/schemas/api";
import { dbSubmitTestimonial } from "@/lib/mutations";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";

/**
 * Submit (or re-submit) the caller's testimonial — growth WS-11. Shares
 * dbSubmitTestimonial with the REST mirror (POST /api/testimonials). Consent
 * is schema-enforced (z.literal(true)); publication requires admin approval.
 */
export async function submitTestimonial(input: {
  quote: string;
  displayName: string;
  contextLabel?: string;
  consent: boolean;
}): Promise<{ ok: true; status: "pending" } | { ok: false; error: string; code?: string }> {
  const parsed = testimonialSubmitSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const user = await requireRequestUser();
  const env  = await getEnvAsync();

  const result = await dbSubmitTestimonial(env.DB_CORE, user.id, {
    quote:        parsed.data.quote,
    displayName:  parsed.data.displayName,
    contextLabel: parsed.data.contextLabel ?? null,
  });

  if (result === "locked") {
    return {
      ok:    false,
      error: "Your story is already published — contact us if you'd like it changed or removed.",
      code:  "testimonial_locked",
    };
  }

  void auditAction({
    userId:       user.id,
    action:       "testimonial.submitted",
    resourceType: "testimonial",
    success:      true,
  });
  track(env, "testimonial_submitted", { userId: user.id });

  revalidatePath("/app/share-your-story");
  return { ok: true, status: "pending" };
}
