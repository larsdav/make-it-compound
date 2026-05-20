# External Services

This file is the source of truth for which third-party services Compound
uses and what for. CLAUDE.md may list alternatives that were evaluated; if
a service isn't here, it isn't in production.

Last reviewed: 2026-05-20

---

## Email — Transactional
- **Provider:** Resend
- **Used for:** magic links, subscription receipts, mid-month nudges, Win of
  the Week, monthly family reports, coach invitations, payment-failed
  notices, account-deletion confirmations.
- **Queue:** `compound-email-queue` (Cloudflare Queue) — every email is
  enqueued, never sent inline from a route.
- **Code paths:** [lib/email.ts](lib/email.ts) (per-template senders) → consumed by
  [src/workers/queue-consumer.ts](src/workers/queue-consumer.ts) which calls Resend.

## Email — Marketing / Newsletter
- **Provider:** ConvertKit
- **Used for:** newsletter list (`/free-budget-kit`, blog subscribers), drip
  sequences not owned by the app (e.g. educational onboarding for non-paying
  leads).
- **Code paths:** [app/api/subscribe/route.ts](app/api/subscribe/route.ts), `NEXT_PUBLIC_CONVERTKIT_FORM_ID` in [lib/constants.ts](lib/constants.ts).

## Bank Data
- **Provider:** Plaid (transactions product only)
- **Sync model:** webhook-driven; no scheduled polling. See CLAUDE.md → "Plaid Integration".

## Payments
- **Provider:** Stripe
- **Plans:** consumer monthly/annual + three coach tiers (see CLAUDE.md → "Compound for Coaches").

## Auth
- **Provider:** Supabase Auth (auth schema only). Magic link + TOTP MFA.

## Hosting / Compute / Storage
- **Provider:** Cloudflare — Workers, D1 (×4), KV, R2, Queues (×3), Vectorize, Workers AI, AI Gateway, Durable Objects, Analytics Engine.

## CMS
- **Provider:** Sanity (blog posts, coach copy, pricing comparison).

## Error Monitoring
- **Provider:** Cloudflare Workers logs + `error.tsx` digests (interim).
  Sentry deferred until paid-user GA — see audit doc.

## Web Analytics
- **Provider:** Cloudflare Web Analytics (cookieless, privacy-friendly).
  Optionally Google Analytics 4 when `NEXT_PUBLIC_GA_ID` is set.
- **Product event tracking:** Cloudflare Analytics Engine via the
  `ANALYTICS` binding — see [lib/analytics/track.ts](lib/analytics/track.ts).

---

## NOT in production

| Service  | Status | Notes |
|---|---|---|
| Postmark | Never wired up. CLAUDE.md previously listed it as a "via compound-email-queue" alternative; the queue consumer only ever called Resend. No env vars to remove. |
| Beehiiv  | Evaluated as a possible newsletter platform but never wired up. ConvertKit is the active newsletter provider. |

If either is reconsidered later, it goes here with a date.
