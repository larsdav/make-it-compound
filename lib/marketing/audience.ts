/**
 * Resend marketing-audience sync — best-effort (replaces lib/convertkit.ts,
 * 2026-06-23 consolidation onto Resend).
 *
 * The newsletter + product-update channels live in Resend's marketing layer
 * (Contacts + Topics), NOT in our DB send path:
 *   • the marketing site captures subscribers via /api/subscribe,
 *   • signed-in users flip the channels in Settings → Notifications,
 *   • broadcasts are composed/sent from the Resend dashboard, targeting a
 *     Segment (audience) filtered by the `audience` contact property and a
 *     Topic (channel) so opted-out contacts are excluded automatically.
 *
 * Model:
 *   • Topic "Newsletter"        → RESEND_TOPIC_NEWSLETTER_ID
 *   • Topic "Product Updates"   → RESEND_TOPIC_PRODUCT_UPDATES_ID
 *     Both created defaultSubscription="opt_out" — nothing is implied; we
 *     explicitly opt a contact into exactly the channel they chose.
 *   • Contact properties: `audience` ("consumer"|"coach"), `signup_source`.
 *
 * Like the ConvertKit module it replaces, every function is BEST-EFFORT:
 *   • no-ops when the relevant topic id isn't configured (dev / preview
 *     without the vars), so callers never error;
 *   • suppressed on the deployed dev worker (suppressOutboundMessaging, which
 *     respects ALLOW_DEV_OUTBOUND) so dev never writes into the prod Resend
 *     contact list;
 *   • swallows API failures and returns a result reason — the caller persists
 *     the local toggle regardless so the UI never appears broken.
 *
 * These paths run on the MAIN worker (web routes). Contact/topic endpoints
 * require a FULL-ACCESS Resend key — the transactional RESEND_API_KEY is a
 * restricted send-only key (least privilege) and 401s here — so this module
 * uses a dedicated RESEND_MARKETING_API_KEY secret. The topic ids are plain
 * wrangler vars (not secrets), so process.env carries them like
 * RESEND_FROM_EMAIL; the marketing key is a secret, resolved from the CF env
 * with a process.env fallback (mirrors createResendClient).
 */

import { Resend } from "resend";
import { getEnvAsync } from "@/lib/cf-context";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { logger } from "@/lib/log";

const log = logger.child({ module: "marketing.audience" });

/** Resolve the full-access marketing key (secret → CF env, with process.env
 *  fallback for jest/non-Workers) and build a client. null when unconfigured. */
async function getMarketingClient(): Promise<Resend | null> {
  let key = process.env.RESEND_MARKETING_API_KEY;
  if (!key) {
    try {
      const env = await getEnvAsync();
      key = (env as unknown as { RESEND_MARKETING_API_KEY?: string }).RESEND_MARKETING_API_KEY;
    } catch { /* not on Workers (jest) — process.env is authoritative */ }
  }
  return key ? new Resend(key) : null;
}

export type MarketingChannel = "newsletter" | "product_updates";

/** Resend event that triggers the "Newsletter Welcome" automation. Fixed name
 *  registered in the Resend account (same in dev + prod — one account). */
const NEWSLETTER_SUBSCRIBED_EVENT = "newsletter.subscribed";

/** Outcome of a best-effort sync — lets the public route distinguish a real
 *  failure (502) from an unconfigured/dev no-op (treated as success). */
export type SyncResult = "ok" | "suppressed" | "unconfigured" | "error";

function topicForChannel(channel: MarketingChannel): string | undefined {
  return channel === "newsletter"
    ? process.env.RESEND_TOPIC_NEWSLETTER_ID
    : process.env.RESEND_TOPIC_PRODUCT_UPDATES_ID;
}

type TopicPref = { id: string; subscription: "opt_in" | "opt_out" };

/**
 * Create-or-update a Resend contact. Tries create first (the common
 * marketing-signup case); on the already-exists error falls back to updating
 * the contact fields + topic subscriptions separately. `ok` is true when every
 * attempted Resend call succeeded; `created` is true only when THIS call made a
 * brand-new contact (used to gate the one-time welcome automation trigger).
 */
async function upsertContact(
  resend: Resend,
  params: {
    email: string;
    firstName?: string | null;
    properties?: Record<string, string | number | null>;
    topics?: TopicPref[];
  },
): Promise<{ ok: boolean; created: boolean }> {
  const { email, firstName, properties, topics } = params;

  const created = await resend.contacts.create({
    email,
    ...(firstName ? { firstName } : {}),
    ...(properties ? { properties } : {}),
    ...(topics ? { topics } : {}),
  });
  if (!created.error) return { ok: true, created: true };

  // Already exists (or create rejected) — update fields + topics in place.
  let ok = true;
  if (firstName || properties) {
    const upd = await resend.contacts.update({
      email,
      ...(firstName ? { firstName } : {}),
      ...(properties ? { properties } : {}),
    });
    if (upd.error) {
      ok = false;
      log.warn("resend_contact_update_failed", { err: upd.error.message });
    }
  }
  if (topics && topics.length > 0) {
    const t = await resend.contacts.topics.update({ email, topics });
    if (t.error) {
      ok = false;
      log.warn("resend_contact_topics_update_failed", { err: t.error.message });
    }
  }
  return { ok, created: false };
}

/**
 * Public newsletter capture (the /api/subscribe form). Creates/updates the
 * contact, stamps the `audience` + `signup_source` properties, and opts them
 * into the Newsletter topic.
 */
export async function subscribeToNewsletter(input: {
  email: string;
  firstName?: string | null;
  audience: "consumer" | "coach";
  source?: string;
}): Promise<SyncResult> {
  const newsletterTopic = process.env.RESEND_TOPIC_NEWSLETTER_ID;
  if (!newsletterTopic) return "unconfigured";
  if (suppressOutboundMessaging()) return "suppressed";

  try {
    const resend = await getMarketingClient();
    if (!resend) return "unconfigured";
    const { ok, created } = await upsertContact(resend, {
      email: input.email,
      firstName: input.firstName ?? undefined,
      properties: { audience: input.audience, signup_source: input.source ?? "unknown" },
      topics: [{ id: newsletterTopic, subscription: "opt_in" }],
    });
    // Fire the welcome automation ONLY for a brand-new subscriber, so a
    // re-subscribe (or a settings-toggle re-add) never re-welcomes. The
    // "Newsletter Welcome" Resend automation triggers on this event and sends
    // the welcome email (with Resend-managed unsubscribe). Best-effort.
    if (created) {
      try { await resend.events.send({ event: NEWSLETTER_SUBSCRIBED_EVENT, email: input.email }); }
      catch (err) { log.warn("resend_welcome_event_failed", { err: err instanceof Error ? err.message : String(err) }); }
    }
    return ok ? "ok" : "error";
  } catch (err) {
    log.warn("resend_newsletter_subscribe_threw", {
      err: err instanceof Error ? err.message : String(err),
    });
    return "error";
  }
}

/**
 * Remove a contact from the Resend marketing audience entirely — account
 * deletion / GDPR right-to-erasure. The contact must not linger in broadcasts
 * after the account is gone. Best-effort: no-op when unconfigured, suppressed
 * on dev, "not found" treated as success (already absent), swallows API errors.
 */
export async function removeMarketingContact(email: string): Promise<SyncResult> {
  if (suppressOutboundMessaging()) return "suppressed";
  try {
    const resend = await getMarketingClient();
    if (!resend) return "unconfigured";
    const res = await resend.contacts.remove({ email });
    if (res.error) {
      if (/not.?found/i.test(res.error.message)) return "ok"; // already erased
      log.warn("resend_contact_remove_failed", { err: res.error.message });
      return "error";
    }
    return "ok";
  } catch (err) {
    log.warn("resend_contact_remove_threw", {
      err: err instanceof Error ? err.message : String(err),
    });
    return "error";
  }
}

/**
 * Flip a single marketing channel for one contact (the in-app preferences
 * toggle + the email-footer unsubscribe). Upserts the contact so a toggle for
 * someone not yet in Resend still records the preference.
 */
export async function setMarketingSubscription(
  email: string,
  channel: MarketingChannel,
  subscribed: boolean,
  firstName?: string | null,
): Promise<SyncResult> {
  const topicId = topicForChannel(channel);
  if (!topicId) return "unconfigured";
  if (suppressOutboundMessaging()) return "suppressed";

  try {
    const resend = await getMarketingClient();
    if (!resend) return "unconfigured";
    // No welcome event here — the in-app toggle / unsubscribe path must not
    // trigger the newsletter welcome automation.
    const { ok } = await upsertContact(resend, {
      email,
      firstName: firstName ?? undefined,
      topics: [{ id: topicId, subscription: subscribed ? "opt_in" : "opt_out" }],
    });
    return ok ? "ok" : "error";
  } catch (err) {
    log.warn("resend_marketing_sync_threw", {
      channel,
      err: err instanceof Error ? err.message : String(err),
    });
    return "error";
  }
}
