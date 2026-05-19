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
