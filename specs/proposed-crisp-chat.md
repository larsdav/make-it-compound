# Crisp Live Chat — Implementation Spec (PROPOSED / NOT YET BUILT)

> **Status: PLANNED — not implemented.** This spec describes a feature to be
> built at a later date. Unlike the other specs in this folder, it does NOT
> describe live code — nothing here is wired yet. When the feature ships, the
> implementer MUST: (1) build to the invariants below, (2) flip this header to
> "Implemented", (3) fill in the real file paths under *Implemented by*, (4) add
> the row to [README.md](README.md), and (5) verify Crisp's CSP origin list
> against their current docs (hosts drift). Until then, treat this as a design
> contract, not a description of reality.
>
> Decisions already locked with the founder (2026-06-08):
> - **Vendor: Crisp.** Plain was eliminated (no synchronous widget; it's an
>   API-first/Slack-Connect desk for developer-tool customers). Intercom was
>   eliminated (per-seat + $0.99/Fin-AI-resolution stacks to $400+/mo — wrong
>   cost shape for a solo founder at low volume; its AI-deflection strength
>   isn't the goal). Crisp: free to start, flat/predictable, the widget *is* the
>   product, covers a mixed consumer+coach audience. Revisit only if coach-B2B
>   support volume later justifies Intercom Fin or Plain.
> - **Scope: public + onboarding surfaces ONLY.** Never the authenticated
>   financial portal.
> - **Onboarding: included, with session/DOM recording DISABLED.**

---

## Purpose

Add Crisp live chat to recover abandons at the highest-friction moments —
marketing/pricing, login/signup, and consumer + coach onboarding (esp. the
Plaid bank-link step, a named top-dropoff point) — **without** loading a
third-party, session-replay-capable widget on any screen that shows Plaid-linked
bank data. Synchronous chat presence is the value email (Resend) doesn't
provide; this is an addition to the existing support channel, not a replacement.

---

## Invariants (MUST hold once implemented)

1. **Crisp MUST NOT load on the authenticated financial portal.** No Crisp
   script and no Crisp CSP origins on `/app/*` (except `/app/onboarding`),
   `/coach/*` (except `/coach/onboarding`), or `/admin/*`. These routes render
   bank balances and Plaid data; a session-replay third party there is a
   privacy/compliance liability.

2. **The two scoping mechanisms MUST agree exactly.** Crisp is gated in two
   independent places — (a) the CSP origin allowlist and (b) the loader script
   mount. Both MUST be driven by the SAME single predicate
   `isChatSurface(pathname)` so they can never drift. A surface where the script
   loads but CSP blocks it (or vice-versa) is a defect.

3. **Chat surfaces are exactly:** `/` and all `(main)` marketing/pricing/
   blog/resources paths; `/login`, `/signup`, `/auth/*`; `/app/onboarding`;
   `/coach/onboarding`. Nothing else.

4. **The portal CSP MUST be byte-for-byte unchanged when chat is off.**
   `buildCsp(nonce)` with no `allowChat` opt MUST produce the identical header
   it produces today. Crisp origins are appended ONLY when `allowChat` is true.
   This is locked by a test (see *Tests*).

5. **Session/DOM recording MUST be disabled on authenticated chat surfaces.**
   On `/app/onboarding` + `/coach/onboarding` (authenticated), Crisp's session
   replay / DOM capture MUST be turned off (`$crisp.push(["safe", true])` or the
   then-current equivalent). Document why inline.

6. **The widget MUST be absent if unconfigured.** When
   `NEXT_PUBLIC_CRISP_WEBSITE_ID` is unset the loader renders nothing and the
   CSP adds nothing. The feature is safe to merge before the ID exists and is
   instantly killable by unsetting the env var. The env var MUST be **optional**
   in `schemas/env.ts` — it MUST NEVER block app startup.

7. **The loader MUST carry the CSP nonce.** Crisp is injected via `next/script`
   (`strategy="afterInteractive"`) so Next stamps the per-request nonce onto the
   tag under `strict-dynamic`. It MUST NOT rely on `'unsafe-inline'` (which is
   intentionally absent from `script-src`).

8. **Mobile parity MUST be addressed explicitly.** The Crisp web widget has no
   `apps/mobile/` equivalent. Per the parity rule, the implementer records an
   explicit deferral note in `apps/mobile/README.md` — it MUST NOT silently
   diverge.

---

## Data model

None. No tables, columns, KV keys, or migrations. State is:

- **Env var:** `NEXT_PUBLIC_CRISP_WEBSITE_ID` (optional, public). Added to
  `schemas/env.ts` (optional) and the CLAUDE.md env block.
- All other state lives in Crisp's hosted dashboard (out of scope for this repo).

---

## Flows

### CSP gating (per request, in middleware)
1. Middleware already computes `pathname` and a per-request `cspNonce`, and
   `applyCsp` is the single chokepoint that sets the header.
2. Compute `const allowChat = isChatSurface(pathname)` once, near the nonce
   block.
3. Thread it through: `applyCsp(response, cspNonce, allowChat)` →
   `buildCsp(cspNonce, { allowChat })`.
4. `buildCsp`, when `allowChat`, appends the Crisp origins to `script-src`,
   `connect-src`, `img-src`, `frame-src`, and `font-src`. Otherwise the header
   is unchanged.

### Widget load (client)
1. `<CrispChat />` (client component) reads `NEXT_PUBLIC_CRISP_WEBSITE_ID`;
   renders nothing if unset.
2. Otherwise it injects the Crisp snippet via `next/script`
   `strategy="afterInteractive"` (nonce-stamped), sets `window.CRISP_WEBSITE_ID`
   and `window.$crisp`, and — on authenticated surfaces — pushes the
   recording-disable directive before/at boot.

### Mounting (which layouts render it)
- `app/(main)/layout.tsx` → render `<CrispChat />` (all marketing).
- `app/(auth)/layout.tsx` → render `<CrispChat />` (login/signup/auth).
- `app/(app)/layout.tsx` → render `<CrispChat recordingDisabled />` **only when**
  `isChatSurface(x-pathname)` is true — i.e. `/app/onboarding` only. The
  `x-pathname` request header is already set by middleware. The rest of `/app`
  gets nothing.
- `app/(coach)/layout.tsx` → same conditional, for `/coach/onboarding` only.
- `app/(admin)/layout.tsx` and root `app/layout.tsx` → **never** render it. (Root
  wraps every group, so it must stay clean.)

---

## Edge cases & rationale

- **Why a single global CSP today, and why a flag instead of per-group headers:**
  CSP is built once in `buildCsp()` and applied in middleware for ALL routes;
  there is no per-route-group CSP. `pathname` is already in scope at every
  `applyCsp` call, so a pathname-driven `allowChat` flag is the minimal, drift-
  free way to scope origins. Adding a parallel CSP system would be more surface
  to get wrong.

- **Why onboarding is included despite being authenticated:** Plaid linking in
  `/app/onboarding` is a named top-dropoff moment; synchronous chat there
  rescues near-conversions. The privacy objection is fully addressed by
  disabling session/DOM capture (Invariant 5) — you get the conversion upside
  without a replay widget watching authenticated screens.

- **Static-rendering cost is currently zero:** A chat widget would normally kill
  static rendering of marketing pages, but the per-request nonce CSP already
  disabled static gen app-wide (see the `csp-nonce-forces-dynamic` memory +
  [security.md](security.md)). So Crisp costs nothing *additional* there.
  **Footgun for the future:** if the CSP→SRI path is ever fixed to restore
  static marketing pages, Crisp becomes the thing blocking it on those routes —
  revisit scoping then.

- **Crisp origin hosts drift.** The exact `*.crisp.chat` subdomains
  (`client.`, `settings.`, `widget.`, `image.`/`storage.`, `game.`/widget frame,
  and the `wss://…relay.crisp.chat` stream host) MUST be confirmed against
  Crisp's official CSP guide at implementation time, not copied from memory.

- **Existing support channel:** Resend inbound (`/api/webhooks/resend`) +
  `ADMIN_ALERT_EMAIL` already provide async email support. Crisp adds synchronous
  presence; it does not replace email.

---

## Implemented by (TO FILL IN AT BUILD TIME — paths below are the intended targets)

- `lib/csp.ts` — `buildCsp(nonce?, opts?: { allowChat?: boolean })` +
  exported `isChatSurface(pathname): boolean`.
- `middleware.ts` — compute `allowChat`, thread through `applyCsp` → `buildCsp`.
- `components/integrations/CrispChat.tsx` — nonce-stamped, env-gated loader with
  optional `recordingDisabled` prop. *(new file)*
- `app/(main)/layout.tsx`, `app/(auth)/layout.tsx` — unconditional mount.
- `app/(app)/layout.tsx`, `app/(coach)/layout.tsx` — conditional mount on
  `isChatSurface(x-pathname)`.
- `schemas/env.ts` — `NEXT_PUBLIC_CRISP_WEBSITE_ID` optional.
- `CLAUDE.md` env block; `apps/mobile/README.md` deferral note.
- Spec updates in the same change: [security.md](security.md) (CSP section),
  [marketing-content-legal.md](marketing-content-legal.md) (new marketing
  third-party).

---

## Tests (TO ADD AT BUILD TIME)

- `__tests__/lib/csp.test.ts` — extend:
  - Crisp origins **present** in `script-src`/`connect-src`/`img-src`/
    `frame-src`/`font-src` when `buildCsp(nonce, { allowChat: true })`.
  - Crisp origins **absent**, and header **identical to the pre-feature
    baseline**, when `allowChat` is false/omitted (Invariant 4).
  - `isChatSurface()` true for each surface in Invariant 3 and false for
    `/app/dashboard`, `/coach/clients/x`, `/admin`, a random `/app/*` route.

---

## Open items to resolve at build time

1. Fetch Crisp's current official CSP origin list — confirm exact subdomains +
   the WebSocket relay host.
2. Confirm `next/script afterInteractive` reliably receives the nonce under this
   `strict-dynamic` config (no `'unsafe-inline'` reliance).
3. Confirm the exact Crisp directive to disable session/DOM recording in the
   current SDK version.
