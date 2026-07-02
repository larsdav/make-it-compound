import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { unauthorized, badRequest as apiBadRequest, rateLimited, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { invalidateCoachDirectoryCache } from "@/lib/coach/directory-cache";
import { r2Url } from "@/lib/r2-public-url";

const log = logger.child({ module: "api.coach.avatar" });

/**
 * POST /api/coach/avatar — upload + resize + persist the coach's directory
 * avatar. Mirrors /api/profile/avatar but writes to coach_profiles.avatar_r2_key
 * (separate column from profiles.avatar_r2_key — the coach's directory photo
 * is intentionally distinct from their personal sidebar avatar).
 *
 * Auth: must be an approved coach.
 *
 * DELETE /api/coach/avatar — remove the directory avatar.
 */

const MAX_BYTES   = 8 * 1024 * 1024;
const ALLOWED     = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const TARGET_SIZE = 256;
const QUALITY     = 80;

function badRequest(message: string) {
  return apiBadRequest(message);
}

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

  // 10 uploads per coach per hour — keeps a stuck client (or a coach
  // experimenting) from chewing through IMAGES transform quota or R2
  // PUT cost. Each upload also bumps the bucket so DELETE is unaffected.
  const limit = rateLimit(`coach-avatar:${coachId}`, 10, 60 * 60 * 1000);
  if (!limit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many uploads. Try again later.");
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) return badRequest("Expected multipart/form-data");

  const form = await request.formData();
  const file = form.get("image");
  if (!(file instanceof File))   return badRequest("Missing 'image' field");
  if (file.size === 0)           return badRequest("Empty file");
  if (file.size > MAX_BYTES)     return badRequest("Image is too large (8 MB max)");
  // Strip ;charset / ;boundary suffix before checking, normalize to lowercase.
  const baseType = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED.has(baseType))    return badRequest("Unsupported image type");

  const env = await getEnvAsync();

  let webpBytes: ArrayBuffer;
  try {
    const result = await env.IMAGES
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .input(file.stream() as any)
      .transform({ width: TARGET_SIZE, height: TARGET_SIZE, fit: "cover", gravity: "auto" })
      .output({ format: "image/webp", quality: QUALITY });
    webpBytes = await result.response().arrayBuffer();
  } catch (err) {
    log.error("images_transform_failed", { coachId, err });
    return serverError("Failed to process image");
  }

  const ts     = Date.now();
  const newKey = `coach-avatars/${coachId}-${ts}.webp`;
  await env.R2.put(newKey, webpBytes, {
    httpMetadata: { contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" },
  });

  const previous = await env.DB_CORE
    .prepare("SELECT avatar_r2_key FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ avatar_r2_key: string | null }>();

  await env.DB_CORE
    .prepare("UPDATE coach_profiles SET avatar_r2_key = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(newKey, coachId)
    .run();

  if (previous?.avatar_r2_key && previous.avatar_r2_key !== newKey) {
    void env.R2.delete(previous.avatar_r2_key).catch((err) => log.warn("r2_delete_failed", { key: previous.avatar_r2_key, err }));
  }

  void auditAction({
    userId:       coachId,
    action:       "coach.avatar.update",
    resourceType: "coach_profile",
    resourceId:   coachId,
    success:      true,
  });

  revalidatePath("/coach/settings");
  revalidatePath("/app/find-a-coach");
  // avatar_r2_key is part of the KV-cached directory payload — revalidatePath
  // only busts Next's render cache, not the ~10min KV directory entries.
  await invalidateCoachDirectoryCache(env);

  return NextResponse.json({ url: r2Url(newKey), key: newKey });
}

export async function DELETE() {
  let coachId: string;
  try { coachId = await assertApprovedCoach(); }
  catch (r) { return r instanceof Response ? r : unauthorized(); }

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT avatar_r2_key FROM coach_profiles WHERE id = ? LIMIT 1")
    .bind(coachId)
    .first<{ avatar_r2_key: string | null }>();

  if (row?.avatar_r2_key) void env.R2.delete(row.avatar_r2_key).catch((err) => log.warn("r2_delete_failed", { key: row.avatar_r2_key, err }));

  await env.DB_CORE
    .prepare("UPDATE coach_profiles SET avatar_r2_key = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(coachId)
    .run();

  void auditAction({
    userId:       coachId,
    action:       "coach.avatar.delete",
    resourceType: "coach_profile",
    resourceId:   coachId,
    success:      true,
  });

  revalidatePath("/coach/settings");
  revalidatePath("/app/find-a-coach");
  // Bust the KV directory cache too (revalidatePath is render-cache only).
  await invalidateCoachDirectoryCache(env);

  return NextResponse.json({ ok: true });
}
