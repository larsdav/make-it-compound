"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { validateInput } from "@/lib/validate";
import { requestDataExportSchema } from "@/schemas/domain/lifecycle";
import { requestDataExport } from "@/lib/lifecycle/data-export";
import { requireRecentMfa } from "@/lib/mfa/step-up";
import { toUserMessage } from "@/lib/errors";

/**
 * User-facing action: queue a data export. The actual generation + email
 * happens in the background worker so we don't hold up the request.
 *
 * Step-up MFA gated — exports egress every transaction the user has, so
 * a stolen session shouldn't be able to fire one without re-proving with
 * the authenticator. Skipped when no factor is enrolled (the helper
 * no-ops without a configured secret OR without an enrolled factor at
 * the JWT level, depending on env).
 */
export async function requestExport(input: { format: "json" | "csv" }) {
  const parsed = validateInput(input, requestDataExportSchema);
  if (!parsed.ok) return { error: parsed.error };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!user.email) return { error: "Your account has no email on file. Please contact support." };

  // Step-up gate. If the user has MFA enrolled and the cookie is stale
  // or missing, return the redirect URL so the client can bounce through
  // /auth/mfa first.
  const stepUp = await requireRecentMfa({ returnTo: "/app/settings/data", userId: user.id });
  if (!stepUp.ok) {
    return {
      error: "Confirm with your authenticator app to continue.",
      stepUpUrl: stepUp.redirectTo,
    };
  }

  try {
    const result = await requestDataExport(user.id, user.email, parsed.data.format);
    if (!result.ok) return { error: result.error };

    revalidatePath("/app/settings/data");
    return { ok: true, exportId: result.exportId };
  } catch (err) {
    return { error: toUserMessage(err) };
  }
}
