/**
 * Maps a classified HomeValueError to the standard API error response shape.
 * Kept out of provider.ts so the pure provider layer never imports the HTTP
 * helper, but co-located with the integration so every route maps consistently.
 */

import { apiError } from "@/lib/api-error";
import { HomeValueError, type HomeValueErrorCategory } from "./provider";

export function homeValueErrorToResponse(err: unknown): Response {
  const category: HomeValueErrorCategory =
    err instanceof HomeValueError ? err.category : "unknown";
  switch (category) {
    case "not_found":
      return apiError(404, "We couldn't find a home value for that address.", { code: "address_not_found" });
    case "invalid_request":
      return apiError(400, "That address doesn't look valid.", { code: "invalid_address" });
    case "auth":
      // Missing/invalid provider key — a server config problem, not the user's.
      return apiError(503, "Home value lookups are temporarily unavailable.", { code: "provider_unavailable" });
    case "rate_limited":
      return apiError(503, "Home value lookups are busy right now. Try again shortly.", { code: "provider_busy" });
    case "transient":
    case "timeout":
    case "circuit_open":
      return apiError(503, "Home value lookups are temporarily unavailable.", { code: "provider_unavailable" });
    default:
      return apiError(500, "Something went wrong estimating that home's value.", { code: "server_error" });
  }
}
