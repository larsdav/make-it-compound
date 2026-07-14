/**
 * POST /api/jobs/index-help — index the help-center catalog into the
 * compound-content Vectorize index (2026-07-14).
 *
 * Help articles live as JSX in app/(main)/help/_articles.tsx; this route
 * renders each body to static markup, strips tags, and feeds the text
 * through the SAME chunked pipeline blog posts use (`indexSanityContent`,
 * type "resource", documentId `help-<slug>`, slug `help/<slug>` — search
 * UIs build hrefs as `/${slug}` for help/ slugs vs `/blog/${slug}` for
 * posts). Idempotent: re-running re-upserts and blind-deletes stale chunks.
 * Run after editing _articles.tsx (manual trigger; content changes rarely).
 *
 * Effect: /api/search and ask-the-blog can now answer support questions
 * ("how do I cancel", "is my bank data safe") from the help center —
 * support deflection, and zero-result mining shows which docs are missing.
 *
 * Auth: `Authorization: Bearer ${JOBS_TRIGGER_SECRET}` (jobs-route standard).
 */

import { NextResponse, type NextRequest } from "next/server";
import { isValidElement, type ReactNode } from "react";
import { getEnvAsync } from "@/lib/cf-context";
import { indexSanityContent } from "@/lib/ai/embeddings";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { unauthorized, serverError } from "@/lib/api-error";
import { ARTICLES } from "@/app/(main)/help/_articles";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.index-help" });

/**
 * Plain-text extraction by walking the JSX tree directly — NOT
 * react-dom/server, which Next's App Router build refuses to bundle into a
 * route handler ("importing a component that imports react-dom/server",
 * 2026-07-14 build break). Help bodies are static JSX whose only component
 * is next/link, and its text lives in props.children, so traversing
 * children strings covers all rendered text without executing anything.
 */
function reactNodeToText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(reactNodeToText).join(" ");
  if (isValidElement(node)) {
    return reactNodeToText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const env = await getEnvAsync();
  let indexed = 0;
  const failures: string[] = [];
  for (const article of ARTICLES) {
    try {
      const text = `${article.summary} ${reactNodeToText(article.body).replace(/\s+/g, " ").trim()}`;
      await indexSanityContent(
        {
          documentId: `help-${article.slug}`,
          type: "resource",
          title: article.title,
          body: text,
          tags: [article.category],
          slug: `help/${article.slug}`,
          isPremium: false,
          tier: "free",
        },
        env,
      );
      indexed++;
    } catch (err) {
      log.error("index_failed", { slug: article.slug, err: String(err) });
      failures.push(article.slug);
    }
  }
  if (indexed === 0 && failures.length > 0) return serverError("Help indexing failed");
  return NextResponse.json({ ok: true, indexed, failures });
}
