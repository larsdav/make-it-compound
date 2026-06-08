"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/auth/server";
import { saveBranding } from "@/lib/coach/branding";

type Result =
  | { ok: true }
  | { ok: false; error: string; fieldErrors?: { brandTagline?: string } };

const BrandingSchema = z.object({
  brandTagline: z.string().trim().max(120, "Tagline must be 120 characters or fewer").optional().or(z.literal("")),
});

export async function updateBranding(input: {
  brandTagline?: string;
}): Promise<Result> {
  const parsed = BrandingSchema.safeParse({
    brandTagline: input.brandTagline ?? "",
  });
  if (!parsed.success) {
    const fieldErrors: { brandTagline?: string } = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as "brandTagline" | undefined;
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, error: Object.values(fieldErrors)[0] ?? "Invalid input", fieldErrors };
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const res = await saveBranding({
    coachId:      user.id,
    brandTagline: parsed.data.brandTagline ?? "",
  });
  if (!res.ok) return { ok: false, error: res.error ?? "Save failed — try again." };
  revalidatePath("/coach/settings");
  return { ok: true };
}
