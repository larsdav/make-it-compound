/**
 * AI Gateway — proxy layer for every external AI provider call.
 *
 * Same request shape as the provider's native API, just routed through
 * `${AI_GATEWAY_URL}/<provider>/<path>`. Cloudflare AI Gateway then handles
 *   • semantic response caching (40–60% cost reduction)
 *   • rate limiting
 *   • model fallback
 *   • per-feature usage analytics (via `cf-aig-metadata` header)
 *
 * `AI_GATEWAY_URL` is populated in wrangler.jsonc[vars] after the
 * `compound-ai-gateway` gateway is created in the CF dashboard. Until then,
 * callers must pass a fallback URL or this throws.
 */

import { getEnvAsync } from "@/lib/cf-context";

export type AIProvider = "anthropic" | "openai" | "workers-ai";

/**
 * Options for routing an `env.AI.run()` call through the Cloudflare AI Gateway.
 * Returns the shape Workers AI expects as the optional third argument:
 *   env.AI.run(model, input, aiRunGatewayOpts("categorize", 86400))
 *
 * Enables semantic response caching, per-feature analytics, and rate-limit
 * surfacing in the AI Gateway dashboard. Without this third arg, calls hit
 * Workers AI directly and bypass the gateway entirely (no cache, no metrics).
 *
 * `cacheTtlSec` controls how long the gateway will serve a cached response
 * for a semantically-equivalent request. Use 0 to disable cache for prompts
 * that vary on every call but where analytics are still useful.
 */
export function aiRunGatewayOpts(
  feature: string,
  cacheTtlSec: number = 86_400,
): { gateway: { id: string; skipCache: boolean; cacheTtl: number; metadata: { feature: string } } } {
  return {
    gateway: {
      id:        AI_GATEWAY_ID,
      skipCache: cacheTtlSec === 0,
      cacheTtl:  cacheTtlSec,
      metadata:  { feature },
    },
  };
}

const AI_GATEWAY_ID = "make-it-compound";

interface AIGatewayOptions extends RequestInit {
  /** Short tag for the CF analytics breakdown (e.g. "categorize", "summary"). */
  feature?: string;
}

export async function aiGatewayFetch(
  provider: AIProvider,
  path: string,
  options: AIGatewayOptions = {},
): Promise<Response> {
  const env = await getEnvAsync();
  if (!env.AI_GATEWAY_URL) {
    throw new Error("AI_GATEWAY_URL is not configured. Set it in wrangler.jsonc[vars].");
  }

  const url = `${env.AI_GATEWAY_URL}/${provider}${path.startsWith("/") ? path : `/${path}`}`;

  const headers = new Headers(options.headers);
  if (options.feature) {
    headers.set("cf-aig-metadata", JSON.stringify({ feature: options.feature }));
  }

  return fetch(url, { ...options, headers });
}
