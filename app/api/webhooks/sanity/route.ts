/**
 * POST /api/webhooks/sanity
 *
 * Sanity content webhook — two jobs on every verified publish/update/delete:
 *
 *  1. ON-DEMAND ISR REVALIDATION (2026-07-14): calls `revalidatePath` on every
 *     Sanity-rendered surface (/blog, /blog/[slug], /thank-you, /sitemap.xml)
 *     so published content goes live in seconds instead of waiting out the
 *     ≤1h ISR window. Requires the OpenNext tag cache (doShardedTagCache in
 *     open-next.config.ts + the NEXT_TAG_CACHE_DO_SHARDED binding in
 *     wrangler.jsonc) — without a tag cache revalidatePath is a SILENT no-op.
 *     Listing surfaces are revalidated on every event (deletes and slug
 *     renames must refresh them too); the detail page is added when a safe
 *     slug is present. The sibling opengraph-image route is deliberately not
 *     revalidated — crawlers re-fetch on share and its own 1h window is fine.
 *
 *  2. Vectorize auto-indexing: create/update → indexSanityContent (upsert),
 *     delete → deleteSanityContent. The Studio's only document type is `post`
 *     (sanity/schemaTypes/postType.ts), mapped here to the Vectorize
 *     ContentType "blog_post". Before 2026-07-14 ALLOWED_TYPES listed only
 *     the non-existent names blog_post/resource/course, so real posts never
 *     indexed; those names stay accepted for forward-compat.
 *
 * Configure in sanity.io/manage → API → Webhooks:
 *   URL        https://makeitcompound.com/api/webhooks/sanity
 *   Trigger    create + update + delete, filter `_type == "post"`
 *   Projection {
 *     "operation": delta::operation(),
 *     "_id": coalesce(after._id, before._id),
 *     "_type": coalesce(after._type, before._type),
 *     "result": after{ _id, _type, title, slug, body, tags }
 *   }
 *   HTTP header `x-sanity-webhook-secret: <SANITY_WEBHOOK_SECRET>` (shared
 *   secret, compared timing-safe; the wrangler secret of the same name —
 *   unset → the route 404s everything, anti-enumeration).
 */

import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { indexSanityContent, deleteSanityContent, type ContentType } from "@/lib/ai/embeddings";
import { timingSafeEqualStr } from "@/lib/crypto";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.webhooks.sanity" });

// Every projected field is `.nullish()`, not `.optional()`: a GROQ projection
// emits `"field": null` for attributes the document doesn't have (e.g. `tags`
// — postType has no such field), and `.optional()` REJECTS null, which made
// the whole payload parse as invalid_body and silently skip indexing AND
// revalidation (found during the 2026-07-14 backfill: 18/18 posts rejected).
const portableTextBlockSchema = z.object({
  _type:    z.string(),
  children: z.array(z.object({ text: z.string().nullish() })).nullish(),
});

const sanityWebhookSchema = z.object({
  _type:     z.string().nullish(),
  _id:       z.string().nullish(),
  operation: z.enum(["create", "update", "delete"]).nullish(),
  result: z.object({
    _id:       z.string().nullish(),
    _type:     z.string().nullish(),
    title:     z.string().max(500).nullish(),
    slug:      z.object({ current: z.string().max(500).nullish() }).nullish(),
    body:      z.union([z.string(), z.array(portableTextBlockSchema)]).nullish(),
    tags:      z.array(z.string().max(200)).max(100).nullish(),
    isPremium: z.boolean().nullish(),
    tier:      z.enum(["free", "subscriber", "coach", "admin"]).nullish(),
  }).nullish(),
});

type PortableTextBlock = z.infer<typeof portableTextBlockSchema>;

/** Studio document type → Vectorize ContentType. `post` is the real type. */
const CONTENT_TYPE_MAP: Record<string, ContentType> = {
  post:      "blog_post",
  blog_post: "blog_post",
  resource:  "resource",
  course:    "course",
};

/** Every statically-rendered surface that reads Sanity content. */
const SANITY_SURFACES = ["/blog", "/thank-you", "/sitemap.xml", "/feed.xml"];

export async function POST(req: NextRequest) {
  const secret   = req.headers.get("x-sanity-webhook-secret");
  const expected = process.env.SANITY_WEBHOOK_SECRET;
  if (!secret || !expected || !timingSafeEqualStr(secret, expected)) {
    return new NextResponse(null, { status: 404 });
  }

  const parsed = sanityWebhookSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    // Sanity sends some non-content events we ignore — return 200 instead of
    // 400 so it doesn't keep retrying.
    return NextResponse.json({ ok: true, ignored: "invalid_body" });
  }
  const body = parsed.data;

  // 1. On-demand revalidation. Best-effort and FIRST: content freshness must
  // never be blocked by a Vectorize failure (and if indexing later throws,
  // Sanity's retry re-runs revalidatePath, which is idempotent).
  const slug = body.result?.slug?.current;
  const revalidated: string[] = [];
  try {
    for (const path of SANITY_SURFACES) {
      revalidatePath(path);
      revalidated.push(path);
    }
    if (slug && /^[\w-]+$/.test(slug)) {
      const detail = `/blog/${slug}`;
      revalidatePath(detail);
      revalidated.push(detail);
    }
  } catch (err) {
    log.error("sanity_revalidate_failed", { err: String(err) });
  }

  const env = await getEnvAsync();
  const docId = body.result?._id ?? body._id;
  if (!docId) return NextResponse.json({ ok: true, revalidated });

  if (body.operation === "delete") {
    await deleteSanityContent([docId], env);
    return NextResponse.json({ ok: true, action: "deleted", revalidated });
  }

  const r = body.result;
  if (!r?.title || !r.slug?.current) return NextResponse.json({ ok: true, revalidated });
  const contentType = CONTENT_TYPE_MAP[(r._type ?? body._type) as string];
  if (!contentType) return NextResponse.json({ ok: true, revalidated });

  const bodyText = typeof r.body === "string" ? r.body : extractPortableText(r.body ?? []);

  await indexSanityContent(
    {
      documentId: docId,
      type: contentType,
      title: r.title,
      body: bodyText,
      tags: r.tags ?? [],
      slug: r.slug.current,
      isPremium: r.isPremium ?? false,
      tier: r.tier ?? "free",
    },
    env,
  );
  return NextResponse.json({ ok: true, action: "indexed", revalidated });
}

function extractPortableText(blocks: PortableTextBlock[]): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b) => b._type === "block")
    .map((b) => (b.children ?? []).map((c) => c.text ?? "").join(""))
    .join(" ");
}
