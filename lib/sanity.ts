import { createClient } from "next-sanity";
import { createImageUrlBuilder } from "@sanity/image-url";
import type { SanityImageSource } from "@sanity/image-url";

const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || "gyw86hod";
const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET || "production";

const sanityClient = createClient({
  projectId,
  dataset,
  apiVersion: "2024-01-01",
  useCdn: true,
});

/**
 * next-sanity has no built-in retry, so a single Sanity CDN timeout/5xx
 * throws straight through a page's RSC render (2026-07-01 incident:
 * /blog/popular-budgeting-methods — content was healthy, the fetch just
 * blipped). Retry once after a short delay before giving up; callers that
 * expect a throw (e.g. to trigger notFound()) still see one after both
 * attempts fail.
 *
 * Only TRANSIENT failures are retried: network errors (no statusCode on the
 * thrown @sanity/client error) and 5xx. A 4xx (bad GROQ, missing dataset,
 * auth) is deterministic — retrying just doubles the latency of the same
 * failure.
 */
function isTransientSanityError(err: unknown): boolean {
  const e = err as { statusCode?: unknown; response?: { statusCode?: unknown } } | null | undefined;
  const status =
    typeof e?.statusCode === "number" ? e.statusCode
    : typeof e?.response?.statusCode === "number" ? e.response.statusCode
    : undefined;
  return status === undefined || status >= 500;
}

const retriedFetch = (async (...args: Parameters<typeof sanityClient.fetch>) => {
  try {
    return await sanityClient.fetch(...args);
  } catch (err) {
    if (!isTransientSanityError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return sanityClient.fetch(...args);
  }
}) as typeof sanityClient.fetch;

/**
 * Exported as an explicit `{ fetch }` object rather than `{ ...sanityClient,
 * fetch }` — spreading a client INSTANCE copies only own enumerable
 * properties and silently drops every prototype method (config, withConfig,
 * listen, …), leaving them `undefined` at runtime. Every caller (blog pages,
 * sitemap, thank-you, OG image) uses only `client.fetch`; if another client
 * method is ever needed, add it here explicitly.
 */
export const client = { fetch: retriedFetch };

const builder = createImageUrlBuilder({ projectId, dataset });

export function urlFor(source: SanityImageSource) {
  return builder.image(source);
}
