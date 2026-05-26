"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { saveBranding } from "@/lib/coach/branding";

type Result = { ok: true } | { ok: false; error: string };

export async function updateBranding(input: {
  brandColor?:   string;
  brandTagline?: string;
}): Promise<Result> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const res = await saveBranding({
    coachId:      user.id,
    brandColor:   input.brandColor   ?? "",
    brandTagline: input.brandTagline ?? "",
  });
  if (!res.ok) return { ok: false, error: res.error ?? "save_failed" };
  revalidatePath("/coach/settings");
  return { ok: true };
}
