/**
 * GET /api/coach/clients/[clientId]/notes/[noteId]/summary
 *
 * AI recap of one session note for its owning coach (Workers AI, in-network
 * — the decrypted note never leaves Cloudflare). 24h KV cache keyed by
 * `note_summary:{coachId}:{noteId}`; the cached value is the short plaintext
 * paraphrase only, never the note body — the encrypted D1 column remains the
 * sensitive store.
 *
 * `{ summary: null }` (200) means "no summary available" — missing note, AI
 * failure, or budget exhaustion. Clients degrade silently; never an error.
 *
 * Admin bypass is refused exactly like the sibling notes routes — session
 * notes (and anything derived from them) are coach-private.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { summarizeSessionNote } from "@/lib/coach/session-notes";
import type { NoteSummaryResponse } from "@/schemas/api/responses";

const CACHE_TTL_SECONDS = 24 * 60 * 60;

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ clientId: string; noteId: string }> },
) {
  const { clientId, noteId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  const env = await getEnvAsync();
  const cacheKey = `note_summary:${user.id}:${noteId}`;

  void logCoachAccess({
    coachId:    user.id,
    customerId: clientId,
    action:     "notes.summary",
    metadata:   { route: "api/coach/clients/[clientId]/notes/[noteId]/summary", noteId },
  });

  const cached = await env.KV_CACHE.get(cacheKey);
  if (cached) {
    return jsonPrivate({ summary: cached } satisfies NoteSummaryResponse);
  }

  const summary = await summarizeSessionNote(user.id, noteId);
  if (summary) {
    await env.KV_CACHE.put(cacheKey, summary, { expirationTtl: CACHE_TTL_SECONDS });
  }
  return jsonPrivate({ summary } satisfies NoteSummaryResponse);
}
