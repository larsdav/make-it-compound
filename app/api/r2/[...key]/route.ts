import { NextResponse, type NextRequest } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimit } from "@/lib/rate-limit";

/**
 * Public R2 proxy. Serves objects from the `compound-files` bucket under
 * a small allow-list of prefixes — never the entire bucket.
 *
 * Versioned filenames at upload time (`<id>-<ts>.webp`) let us return an
 * `immutable` cache header, so a given URL is permanently safe to cache.
 * When the avatar changes, the user gets a *new* URL.
 */

// Allow-listed prefixes. Everything else returns 404.
const ALLOWED_PREFIXES = ["avatars/", "coach-avatars/"];

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ key: string[] }> },
) {
  // Light per-isolate throttle — avatars are CDN-cached `immutable`, so origin
  // hits are rare; this caps cost-amplification from a client that bypasses the
  // cache with cache-busting query strings. Generous (240/min/IP/isolate).
  const ip =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const rl = rateLimit(`r2:ip:${ip}`, 240, 60_000);
  if (!rl.allowed) {
    return new NextResponse(null, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
    });
  }

  const { key: keyParts } = await params;
  const key = keyParts.join("/");

  if (!ALLOWED_PREFIXES.some((p) => key.startsWith(p))) {
    return new NextResponse(null, { status: 404 });
  }

  const env = await getEnvAsync();
  const object = await env.R2.get(key);
  if (!object) return new NextResponse(null, { status: 404 });

  // If-None-Match support — respect browser/CDN revalidation
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch === object.httpEtag) {
    return new NextResponse(null, { status: 304 });
  }

  return new NextResponse(object.body as unknown as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type":  object.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
      "ETag":          object.httpEtag,
    },
  });
}
