/**
 * POST /api/webhooks/sanity
 *
 * Auto-indexes published Sanity content into the Vectorize content index.
 * Configure in Sanity Studio: Manage → API → Webhooks → add the deployed
 * URL with a shared secret on the `x-sanity-webhook-secret` header. Filter
 * to documents of type `blog_post`, `resource`, or `course`.
 *
 * Operations:
 *   create / update → indexSanityContent (upsert)
 *   delete          → deleteSanityContent
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { indexSanityContent, deleteSanityContent } from "@/lib/ai/embeddings";

/**
 * Constant-time string compare. Avoids early-exit on the first mismatched
 * byte so an attacker can't use response-time differences to discover the
 * secret. Works on equal-length and different-length inputs alike.
 */
function timingSafeEqual(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

const portableTextBlockSchema = z.object({
  _type:    z.string(),
  children: z.array(z.object({ text: z.string().optional() })).optional(),
});

const sanityWebhookSchema = z.object({
  _type:     z.string().optional(),
  _id:       z.string().optional(),
  operation: z.enum(["create", "update", "delete"]).optional(),
  result: z.object({
    _id:       z.string().optional(),
    _type:     z.string().optional(),
    title:     z.string().max(500).optional(),
    slug:      z.object({ current: z.string().max(500).optional() }).optional(),
    body:      z.union([z.string(), z.array(portableTextBlockSchema)]).optional(),
    tags:      z.array(z.string().max(200)).max(100).optional(),
    isPremium: z.boolean().optional(),
    tier:      z.enum(["free", "subscriber", "coach", "admin"]).optional(),
  }).optional(),
});

type PortableTextBlock = z.infer<typeof portableTextBlockSchema>;

const ALLOWED_TYPES = new Set(["blog_post", "resource", "course"]);

export async function POST(req: NextRequest) {
  const secret   = req.headers.get("x-sanity-webhook-secret");
  const expected = process.env.SANITY_WEBHOOK_SECRET;
  if (!secret || !expected || !timingSafeEqual(secret, expected)) {
    return new NextResponse(null, { status: 404 });
  }

  const parsed = sanityWebhookSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    // Sanity sends some non-content events we ignore — return 200 instead of
    // 400 so it doesn't keep retrying.
    return NextResponse.json({ ok: true, ignored: "invalid_body" });
  }
  const body = parsed.data;

  const env = await getEnvAsync();
  const docId = body.result?._id ?? body._id;
  if (!docId) return NextResponse.json({ ok: true });

  if (body.operation === "delete") {
    await deleteSanityContent([docId], env);
    return NextResponse.json({ ok: true, action: "deleted" });
  }

  const r = body.result;
  if (!r?.title || !r.slug?.current) return NextResponse.json({ ok: true });
  const type = (r._type ?? body._type) as string;
  if (!ALLOWED_TYPES.has(type)) return NextResponse.json({ ok: true });

  const bodyText = typeof r.body === "string" ? r.body : extractPortableText(r.body ?? []);

  await indexSanityContent(
    {
      documentId: docId,
      type: type as "blog_post" | "resource" | "course",
      title: r.title,
      body: bodyText,
      tags: r.tags ?? [],
      slug: r.slug.current,
      isPremium: r.isPremium ?? false,
      tier: r.tier ?? "free",
    },
    env,
  );
  return NextResponse.json({ ok: true, action: "indexed" });
}

function extractPortableText(blocks: PortableTextBlock[]): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b) => b._type === "block")
    .map((b) => (b.children ?? []).map((c) => c.text ?? "").join(""))
    .join(" ");
}
