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
import { getEnvAsync } from "@/lib/cf-context";
import { indexSanityContent, deleteSanityContent, type ContentTier } from "@/lib/ai/embeddings";

interface PortableTextBlock {
  _type: string;
  children?: Array<{ text?: string }>;
}

interface SanityWebhookBody {
  _type?: string;
  _id?: string;
  operation?: "create" | "update" | "delete";
  result?: {
    _id?: string;
    _type?: string;
    title?: string;
    slug?: { current?: string };
    body?: PortableTextBlock[] | string;
    tags?: string[];
    isPremium?: boolean;
    tier?: ContentTier;
  };
}

const ALLOWED_TYPES = new Set(["blog_post", "resource", "course"]);

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-sanity-webhook-secret");
  if (!secret || secret !== process.env.SANITY_WEBHOOK_SECRET) {
    return new NextResponse(null, { status: 404 });
  }

  let body: SanityWebhookBody;
  try {
    body = await req.json() as SanityWebhookBody;
  } catch {
    return NextResponse.json({ ok: true });
  }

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
