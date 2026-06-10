import { GENERIC_ERRORS } from "@/lib/errors/messages";

/**
 * Converts a raw database/API error into a user-safe message.
 * Never leaks schema details, constraint names, or stack traces.
 * Copy lives in lib/errors/messages.ts.
 */
export function toUserMessage(error: unknown, fallback: string = GENERIC_ERRORS.fallback): string {
  if (error === null || (!(error instanceof Error) && typeof error !== "object")) return fallback;

  const msg = (error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? "")).toLowerCase();

  if (msg.includes("unique") || msg.includes("duplicate")) {
    return GENERIC_ERRORS.duplicate;
  }
  if (msg.includes("foreign key") || msg.includes("violates")) {
    return GENERIC_ERRORS.referenced;
  }
  if (msg.includes("not found") || msg.includes("no rows")) {
    return GENERIC_ERRORS.notFound;
  }
  if (msg.includes("permission") || msg.includes("policy") || msg.includes("rls") || msg.includes("unauthorized")) {
    return GENERIC_ERRORS.noPermission;
  }
  if (msg.includes("jwt") || msg.includes("token") || msg.includes("session")) {
    return GENERIC_ERRORS.sessionExpired;
  }
  if (msg.includes("network") || msg.includes("fetch") || msg.includes("timeout")) {
    return GENERIC_ERRORS.network;
  }

  return fallback;
}
