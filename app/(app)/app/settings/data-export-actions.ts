"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { validateInput } from "@/lib/validate";
import { requestDataExportSchema } from "@/schemas/domain/lifecycle";
import { requestDataExport } from "@/lib/lifecycle/data-export";
import { toUserMessage } from "@/lib/errors";

/**
 * User-facing action: queue a data export. The actual generation + email
 * happens in the background worker so we don't hold up the request.
 */
export async function requestExport(input: { format: "json" | "csv" }) {
  const parsed = validateInput(input, requestDataExportSchema);
  if (!parsed.ok) return { error: parsed.error };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  if (!user.email) return { error: "Your account has no email on file. Please contact support." };

  try {
    const result = await requestDataExport(user.id, user.email, parsed.data.format);
    if (!result.ok) return { error: result.error };

    revalidatePath("/app/settings");
    return { ok: true, exportId: result.exportId };
  } catch (err) {
    return { error: toUserMessage(err) };
  }
}
