import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { invalidateProfileCache } from "@/lib/subscription";
import { auditAction } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { unauthorized, badRequest as apiBadRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { r2Url } from "@/lib/r2-public-url";

const log = logger.child({ module: "api.profile.avatar" });

/**
 * POST /api/profile/avatar — upload + resize + persist user avatar.
 *
 * Flow:
 *   1. Auth (session cookie via Supabase)
 *   2. Read multipart form, validate type + size
 *   3. Resize to 128x128 WebP via env.IMAGES
 *   4. Write to R2 as `avatars/<userId>-<ts>.webp`
 *   5. Update profiles.avatar_r2_key
 *   6. Delete the previous R2 object (best-effort)
 *   7. Return the new public URL
 *
 * DELETE /api/profile/avatar — remove the avatar.
 */

const MAX_BYTES   = 8 * 1024 * 1024; // 8 MB before transform
const ALLOWED     = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const TARGET_SIZE = 128;
const QUALITY     = 80;

function badRequest(message: string) {
  return apiBadRequest(message);
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    return badRequest("Expected multipart/form-data");
  }

  const form = await request.formData();
  const file = form.get("image");
  if (!(file instanceof File)) return badRequest("Missing 'image' field");
  if (file.size === 0)        return badRequest("Empty file");
  if (file.size > MAX_BYTES)  return badRequest("Image is too large (8 MB max)");
  // Strip ;charset / ;boundary suffix before checking, normalize to lowercase.
  const baseType = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED.has(baseType)) return badRequest("Unsupported image type");

  const env = await getEnvAsync();

  // Resize + convert to WebP. The IMAGES binding handles the heavy lifting
  // server-side, so the client only ever sends the original — no canvas
  // hackery in the browser.
  let webpBytes: ArrayBuffer;
  try {
    const result = await env.IMAGES
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .input(file.stream() as any)
      .transform({ width: TARGET_SIZE, height: TARGET_SIZE, fit: "cover", gravity: "auto" })
      .output({ format: "image/webp", quality: QUALITY });
    webpBytes = await result.response().arrayBuffer();
  } catch (err) {
    log.error("images_transform_failed", { err });
    return serverError("Failed to process image");
  }

  // Write the new object. Timestamp suffix is our cache-bust mechanism.
  const ts     = Date.now();
  const newKey = `avatars/${user.id}-${ts}.webp`;
  await env.R2.put(newKey, webpBytes, {
    httpMetadata: { contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" },
  });

  // Look up the previous key BEFORE overwriting, so we can delete it.
  const previous = await env.DB_CORE
    .prepare("SELECT avatar_r2_key FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ avatar_r2_key: string | null }>();

  await env.DB_CORE
    .prepare("UPDATE profiles SET avatar_r2_key = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(newKey, user.id)
    .run();

  // Best-effort cleanup of the prior object. Don't block the response on it.
  if (previous?.avatar_r2_key && previous.avatar_r2_key !== newKey) {
    void env.R2.delete(previous.avatar_r2_key).catch(() => undefined);
  }

  // Bust the cached profile so the new avatar shows on the next render
  // rather than up to 30s later.
  await invalidateProfileCache(env.KV_CACHE, user.id);

  void auditAction({
    userId:       user.id,
    action:       "profile.avatar.update",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
  });

  revalidatePath("/app/settings");
  revalidatePath("/app", "layout");

  return NextResponse.json({
    url:    r2Url(newKey),
    key:    newKey,
    bytes:  webpBytes.byteLength,
  });
}

export async function DELETE() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare("SELECT avatar_r2_key FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ avatar_r2_key: string | null }>();

  if (row?.avatar_r2_key) {
    void env.R2.delete(row.avatar_r2_key).catch(() => undefined);
  }

  await env.DB_CORE
    .prepare("UPDATE profiles SET avatar_r2_key = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .bind(user.id)
    .run();

  await invalidateProfileCache(env.KV_CACHE, user.id);

  void auditAction({
    userId:       user.id,
    action:       "profile.avatar.delete",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
  });

  revalidatePath("/app/settings");
  revalidatePath("/app", "layout");

  return NextResponse.json({ ok: true });
}
