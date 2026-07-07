/**
 * POST /api/testimonials — REST mirror of the `submitTestimonial` Server
 * Action (growth WS-11; both call lib/mutations/testimonials.dbSubmitTestimonial).
 * Mobile has no screen for this yet (web-parity-gaps: email-link-driven
 * one-shot flow), but the mirror exists so one can be added without server work.
 *
 * Stable codes: 409 `testimonial_locked` (an approved story can't be
 * rewritten from the client — the admin queue unpublishes first).
 */

import { NextRequest, NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { testimonialSubmitSchema } from "@/schemas/api";
import { dbSubmitTestimonial } from "@/lib/mutations";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { unauthorized, apiError } from "@/lib/api-error";

export async function POST(request: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = await validateBody(request, testimonialSubmitSchema);
  if (!parsed.ok) return parsed.response;

  const env = await getEnvAsync();
  const result = await dbSubmitTestimonial(env.DB_CORE, user.id, {
    quote:        parsed.data.quote,
    displayName:  parsed.data.displayName,
    contextLabel: parsed.data.contextLabel ?? null,
  });

  if (result === "locked") {
    return apiError(
      409,
      "Your story is already published — contact us if you'd like it changed or removed.",
      { code: "testimonial_locked" },
    );
  }

  void auditAction({
    userId:       user.id,
    action:       "testimonial.submitted",
    resourceType: "testimonial",
    success:      true,
  });
  track(env, "testimonial_submitted", { userId: user.id });

  return NextResponse.json({ status: "pending" });
}
