import { NextResponse, type NextRequest } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";

/**
 * Public R2 proxy. Serves objects from the `compound-files` bucket under
 * a small allow-list of prefixes — never the entire bucket.
 *
 * Versioned filenames at upload time (`<id>-<ts>.webp`) let us return an
 * `immutable` cache header, so a given URL is permanently safe to cache.
 * When the avatar changes, the user gets a *new* URL.
 */

// Allow-listed prefixes. Everything else returns 404.
const ALLOWED_PREFIXES = ["avatars/"];

export const runtime = "edge";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ key: string[] }> },
) {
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
