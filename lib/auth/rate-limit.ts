/**
 * Parsing for Supabase auth rate-limit errors.
 *
 * Supabase signals a throttled send three ways — HTTP 429, the
 * `over_email_send_rate_limit` / `over_request_rate_limit` codes, or a message
 * beginning "For security purposes…" — and only the last carries the wait, in
 * prose: "you can only request this after 41 seconds". There is no
 * `Retry-After` on the SDK error, so prose is the only source.
 *
 * The parse used to be inlined three times in
 * app/(auth)/auth/sign-in/actions.ts and missing entirely from the
 * accept-invite flow. It lives here because a "use server" module can only
 * export async functions, so the two auth action files can't share a helper
 * between themselves.
 *
 * Copy is NOT built here — that's `authRateLimitMessage` in
 * lib/errors/messages.ts, so all user-facing strings stay in one reviewable
 * place (CLAUDE.md §Active contracts).
 */

/**
 * Pull the retry window out of a Supabase rate-limit message.
 * Returns seconds, or null when the message doesn't state one.
 */
export function parseRetryAfterSeconds(message: string | null | undefined): number | null {
  if (!message) return null;
  const seconds = message.match(/(\d+)\s*seconds?/i);
  if (seconds) return Number.parseInt(seconds[1]!, 10);
  const minutes = message.match(/(\d+)\s*minutes?/i);
  if (minutes) return Number.parseInt(minutes[1]!, 10) * 60;
  return null;
}

/**
 * True when a Supabase auth error is a rate limit rather than a real failure.
 * Callers use this to downgrade logging to `warn` (a throttled retry is
 * routine, not a Sentry Issue) as well as to pick the user-facing copy.
 */
export function isSupabaseRateLimitError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { status, code, message } = error as { status?: number; code?: string; message?: string };
  return (
    status === 429 ||
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    /for security purposes/i.test(message ?? "")
  );
}
