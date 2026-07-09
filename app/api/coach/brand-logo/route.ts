import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import { isPlatformAdminById } from "@/lib/auth/require-admin";
import { auditAction } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { unauthorized, badRequest as apiBadRequest, forbidden, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { r2Url } from "@/lib/r2-public-url";

const log = logger.child({ module: "api.coach.brand-logo" });

/**
 * POST /api/coach/brand-logo — upload the Pro-tier white-label logo shown in
 * connected clients' portal sidebar. Writes coach_profiles.brand_logo_r2_key.
 *
 * Auth: must be an approved coach AND on the Pro plan (same gate as
 * saveBranding for the color/tagline). DELETE is allowed for any approved
 * coach so a downgraded coach can still clean up their key.
 *
 * Logos are variable-aspect (wordmarks are wide), so unlike the square avatar
 * we scale-down to a max width and let height ride — no forced crop.
 *
 * SVG is intentionally NOT accepted: SVGs can carry <script>/event handlers,
 * and the stored object is publicly navigable on the assets domain, so a
 * malicious SVG would be a stored-XSS vector on direct navigation. Raster
 * formats are normalised to webp by IMAGES, which strips any active content.
 */

const MAX_BYTES  = 8 * 1024 * 1024;
const ALLOWED    = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_WIDTH  = 320;
const QUALITY    = 85;

async function assertApprovedCoach(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Response(null, { status: 401 });
  const env = await getEnvAsync();
  const cp = await env.DB_CORE
    .prepare("SELECT application_status FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ application_status: string }>();
  if (!cp || cp.application_status !== "approved") {
    throw new Response(null, { status: 404 });
  }
  return user.id;
}

export async function POST(request: NextRequest) {
  let coachId: string;
  try { coachId = await assertApprovedCoach(); }
  catch (r) { return r instanceof Response ? r : unauthorized(); }

  const env = await getEnvAsync();

  // White-label is Pro-only — gate server-side so a non-Pro coach can't write
  // the column via a hand-crafted request. Founder admin bypass mirrors
  // saveBranding's (lib/coach/branding.ts) — only consulted when the plan
  // check would otherwise deny, fails closed on error.
  const sub = await getCoachSubscriptionState(coachId);
  if (!sub.hasActive || sub.plan !== "pro") {
    if (!(await isPlatformAdminById(coachId, env).catch(() => false))) {
      return forbidden("White-label branding is available on the Pro plan only");
    }
  }

  // 10 uploads per coach per hour — bounds IMAGES transform + R2 PUT cost.
  const limit = rateLimit(`coach-brand-logo:${coachId}`, 10, 60 * 60 * 1000);
  if (!limit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many uploads. Try again later.");
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) return apiBadRequest("Expected multipart/form-data");

  const form = await request.formData();
  const file = form.get("image");
  if (!(file instanceof File))   return apiBadRequest("Missing 'image' field");
  if (file.size === 0)           return apiBadRequest("Empty file");
  if (file.size > MAX_BYTES)     return apiBadRequest("Image is too large (8 MB max)");
  const baseType = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED.has(baseType))    return apiBadRequest("Unsupported image type");

  // Always normalise through IMAGES to webp — this re-encodes the pixels and
  // drops any embedded active content, so only inert raster data is stored.
  let bytes: ArrayBuffer;
  try {
    const result = await env.IMAGES
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .input(file.stream() as any)
      .transform({ width: MAX_WIDTH, fit: "scale-down" })
      .output({ format: "image/webp", quality: QUALITY });
    bytes = await result.response().arrayBuffer();
  } catch (err) {
    log.error("images_transform_failed", { coachId, err });
    return serverError("Failed to process image");
  }

  const ts     = Date.now();
  const newKey = `coach-brand-logos/${coachId}-${ts}.webp`;
  await env.R2.put(newKey, bytes, {
    httpMetadata: { contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" },
  });

  const previous = await env.DB_CORE
    .prepare("SELECT brand_logo_r2_key FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ brand_logo_r2_key: string | null }>();

  await env.DB_CORE
    .prepare("UPDATE coach_profiles SET brand_logo_r2_key = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(newKey, coachId)
    .run();

  if (previous?.brand_logo_r2_key && previous.brand_logo_r2_key !== newKey) {
    void env.R2.delete(previous.brand_logo_r2_key).catch((err) => log.warn("r2_delete_failed", { key: previous.brand_logo_r2_key, err }));
  }

  void auditAction({
    userId:       coachId,
    action:       "coach.brand_logo.update",
    resourceType: "coach_profile",
    resourceId:   coachId,
    success:      true,
  });

  // Connected clients pick up the change within the 5-minute branding KV TTL
  // (lib/coach/branding.ts) — coach-side edits intentionally aren't fanned out.
  revalidatePath("/coach/settings");

  return NextResponse.json({ url: r2Url(newKey), key: newKey });
}

export async function DELETE() {
  let coachId: string;
  try { coachId = await assertApprovedCoach(); }
  catch (r) { return r instanceof Response ? r : unauthorized(); }

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT brand_logo_r2_key FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ brand_logo_r2_key: string | null }>();

  if (row?.brand_logo_r2_key) void env.R2.delete(row.brand_logo_r2_key).catch((err) => log.warn("r2_delete_failed", { key: row.brand_logo_r2_key, err }));

  await env.DB_CORE
    .prepare("UPDATE coach_profiles SET brand_logo_r2_key = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(coachId)
    .run();

  void auditAction({
    userId:       coachId,
    action:       "coach.brand_logo.delete",
    resourceType: "coach_profile",
    resourceId:   coachId,
    success:      true,
  });

  revalidatePath("/coach/settings");

  return NextResponse.json({ ok: true });
}
