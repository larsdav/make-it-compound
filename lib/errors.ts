/**
 * Converts a raw database/API error into a user-safe message.
 * Never leaks schema details, constraint names, or stack traces.
 */
export function toUserMessage(error: unknown, fallback = "Something went wrong. Please try again."): string {
  if (error === null || (!(error instanceof Error) && typeof error !== "object")) return fallback;

  const msg = (error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? "")).toLowerCase();

  if (msg.includes("unique") || msg.includes("duplicate")) {
    return "That value already exists. Please use a different one.";
  }
  if (msg.includes("foreign key") || msg.includes("violates")) {
    return "This item is referenced elsewhere and cannot be changed.";
  }
  if (msg.includes("not found") || msg.includes("no rows")) {
    return "The requested item could not be found.";
  }
  if (msg.includes("permission") || msg.includes("policy") || msg.includes("rls") || msg.includes("unauthorized")) {
    return "You don't have permission to do that.";
  }
  if (msg.includes("jwt") || msg.includes("token") || msg.includes("session")) {
    return "Your session has expired. Please sign in again.";
  }
  if (msg.includes("network") || msg.includes("fetch") || msg.includes("timeout")) {
    return "Network error. Please check your connection and try again.";
  }

  return fallback;
}
