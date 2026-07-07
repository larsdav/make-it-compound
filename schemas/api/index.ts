/**
 * Request and response schemas for every API route.
 *
 * Convention:
 *   • `xxxRequestSchema`  validates the incoming body (used by validateBody())
 *   • `xxxResponseSchema` validates what we send back (used in tests + smoke checks)
 *
 * Routes that are simple GETs with no body (e.g. /api/health, /api/auth/sign-out)
 * are not listed here.
 */

import { z } from "zod";
import { email, uuid, shortText, householdSize } from "@/schemas/primitives";

// ── POST /api/subscribe (newsletter) ──────────────────────────────────────────

export const subscribeRequestSchema = z.object({
  email,
  firstName:    z.string().trim().max(60).optional(),
  audience:     z.enum(["coach", "consumer"]),
  signupSource: z.string().trim().max(100).optional(),
  // Cloudflare Turnstile token from the client widget. This is OUR own
  // verified route (not a Supabase auth call), so the server redeems the
  // token via lib/turnstile.ts. Optional at the schema level so the dev
  // sentinel ("dev") and the no-site-key path still parse; the route fails
  // closed in production when the secret is configured. Length-capped to a
  // sane ceiling — real tokens are ~500-1500 chars.
  captchaToken: z.string().min(1).max(4000).optional(),
  // Email-gated lead magnet to deliver after capture (growth WS-11). Allowlist
  // — the route maps the slug to a file and emails the link.
  resource:     z.enum(["family-budget-starter-kit"]).optional(),
});

export type SubscribeRequest = z.infer<typeof subscribeRequestSchema>;

// ── POST /api/testimonials (share your story — growth WS-11) ─────────────────

export const testimonialSubmitSchema = z.object({
  quote:        z.string().trim().min(20, "Tell us a little more — at least 20 characters.").max(400),
  displayName:  z.string().trim().min(2).max(60),
  /** Optional context line shown under the name, e.g. "Paid off $8k of debt". */
  contextLabel: z.string().trim().max(80).optional(),
  // The form's consent checkbox — must be literally true (publication consent).
  consent:      z.literal(true),
});
export type TestimonialSubmit = z.infer<typeof testimonialSubmitSchema>;

export const subscribeResponseSchema = z.object({
  success: z.literal(true),
});

// ── POST /api/admin/invite ────────────────────────────────────────────────────

export const adminInviteRequestSchema = z.object({
  email,
  first_name:     z.string().trim().max(60).optional().nullable(),
  last_name:      z.string().trim().max(60).optional().nullable(),
  // Forms send strings; this transforms to a positive integer or null.
  // `.optional()` at the field level keeps the whole property omittable.
  household_size: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => {
      if (v === null || v === undefined || v === "") return null;
      const n = typeof v === "number" ? v : parseInt(v, 10);
      return Number.isFinite(n) && n > 0 ? n : null;
    })
    .pipe(householdSize.nullable()),
});

export type AdminInviteRequest = z.infer<typeof adminInviteRequestSchema>;

export const adminInviteResponseSchema = z.object({
  inviteUrl:  z.string().url(),
  expiresAt:  z.string().datetime({ offset: true }),
  emailSent:  z.boolean(),
});

// ── POST /api/admin/invite/resend ─────────────────────────────────────────────

export const adminInviteResendRequestSchema = z.object({
  id: uuid,
});

export const adminInviteResendResponseSchema = z.object({
  inviteUrl:  z.string().url(),
  expiresAt:  z.string().datetime({ offset: true }),
  email:      z.string(),
  emailSent:  z.boolean(),
});

// ── POST /api/account/delete ──────────────────────────────────────────────────

export const accountDeleteRequestSchema = z.object({
  confirm: z.literal("delete my account"),
});

// ── GET /api/transactions/export ──────────────────────────────────────────────

export const transactionExportQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, "Month must be YYYY-MM."),
});

// ── GET /api/invites/redeem ───────────────────────────────────────────────────

export const invitesRedeemQuerySchema = z.object({
  // Plaid tokens are typically 43-char base64url, but we keep this lenient.
  // The DB lookup is what enforces validity — schema is just a sanity check.
  token: z.string().min(1).max(200),
});

// ── POST /api/plaid/webhook ───────────────────────────────────────────────────

/**
 * Plaid webhook bodies vary by webhook_type. We validate only the envelope
 * here; the dispatch switch handles the type-specific payload.
 */
export const plaidWebhookEnvelopeSchema = z.object({
  webhook_type:    z.string().max(50),
  webhook_code:    z.string().max(100).optional(),
  item_id:         z.string().max(100).optional(),
  environment:     z.string().max(20).optional(),
}).passthrough(); // allow Plaid-specific extra fields

// ── Auth sign-in (Server Action body) ─────────────────────────────────────────

export const requestMagicLinkSchema = z.object({
  email,
  redirectTo: z.string().url(),
  // Cloudflare Turnstile token from the client widget. Required when the
  // Supabase project has captcha enforcement turned on. Length-capped to
  // a sane ceiling — real tokens are ~500-1500 chars.
  captchaToken: z.string().min(1).max(4000).optional(),
});

// ── Generic error response ────────────────────────────────────────────────────

export const errorResponseSchema = z.object({
  error:  z.string(),
  /** Per-field validation problems, only included on 400 from validateBody(). */
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

// Re-exports of unused-here items so consumers can pull everything from one place.
export { shortText };
