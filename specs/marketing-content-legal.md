# Marketing, Content & Legal

## Purpose

The public marketing site (`/` and siblings), the Sanity-backed blog/resources,
and the legal-acceptance system. The site leads with the coach pitch; individuals
are the secondary self-serve path.

## Invariants

- **Naming conventions are binding** (see [00-architecture.md](00-architecture.md)).
  "Make It Compound" (company) and "Compound" (app) coexist — never substitute one
  for the other. Forbidden: "Make It Compound App", "The Compound App",
  "MIC Compound".
- **Marketing pages default to dynamic rendering; specific routes are
  deliberately carved out to static/ISR (2026-07-02; `/blog/[slug]`
  restriction lifted 2026-07-10).** The root layout used to read `headers()`
  (portal theme class), which throws `DynamicServerError` in any
  static-generation render — removed in the 2026-07-08 SEO audit (theme is
  now stamped by `PortalThemeScript` in the portal layouts only; see the
  comment in `app/layout.tsx`), so static/ISR is possible again project-wide.
  **`/blog/[slug]` runs ISR again as of 2026-07-10** (`export const
  revalidate = 3600` + `generateStaticParams`, reversing its 2026-07-02
  `force-dynamic` pin) now that BOTH root causes of that incident are fixed
  and guarded: (a) the root layout no longer calls `headers()` (above), and
  (b) `NEXT_PUBLIC_SANITY_PROJECT_ID`/`NEXT_PUBLIC_SANITY_DATASET` are
  guaranteed present at build time (committed in `.env.build.{prod,dev}`,
  enforced by `__tests__/build-env.test.ts`). `generateStaticParams` still
  tolerates a missing/placeholder Sanity build env by returning `[]` —
  `dynamicParams` defaults to true, so an empty list just means every slug
  renders on demand at request time, never a build crash: the original
  incident was that EMPTY-params combination landing on a root layout that
  threw on every on-demand static render, and both sides are now closed, not
  just papered over with `force-dynamic`. Caching split: HTML at the CF edge
  (`s-maxage=300`, next.config.ts), Sanity data via per-fetch `next: {
  revalidate: 3600 }`.
  - **Post-CSP-split exception (2026-07-07):** the homepage (`(main)/page.tsx`)
    and `/coaches/apply` were carved out to statically prerender + ISR
    (`export const revalidate = 3600`) so the `SIGNUPS_ENABLED` "coming soon"
    branch re-evaluates in the worker on a ≤1h window (the root layout no longer
    forces those two dynamic). These, plus `/blog/[slug]` and `/c/[slug]`
    (below), are the routes carved out to static/ISR — a NEW marketing route
    still defaults to dynamic unless deliberately opted in. Background
    revalidation for all of them depends on the OpenNext DO revalidation queue
    being wired (`queue: doQueue` + `NEXT_CACHE_DO_QUEUE`); without it the ≤1h
    refresh silently never runs — see
    [background-jobs-and-workers.md](background-jobs-and-workers.md) §Main worker.
    (`/blog` — the LIST page, not `[slug]` — is a third, pre-existing ISR page:
    `export const revalidate = 3600` since 2026-05-14, live again once the root
    layout stopped reading `headers()` in the 2026-07-08 SEO audit.)
  - **`/c/[slug]` (public coach landing) is ISR too** — `export const
    revalidate = 300`, the same 5-minute pattern as `/coaches`;
    `generateStaticParams` returns `[]` (coach slugs live in D1, unreachable
    at build time) so every slug renders on demand, mirroring `/blog/[slug]`'s
    guard.
  - **Build-time Sanity env (2026-07-10 incident).** The `NEXT_PUBLIC_SANITY_*`
    vars MUST live in the committed `.env.build.{prod,dev}` files, not only
    wrangler.jsonc — `NEXT_PUBLIC_*` is statically inlined at `next build`, so
    a runtime-only var compiles to `undefined`. The data guards in
    `app/(main)/blog/page.tsx` and `app/thank-you/page.tsx` then
    short-circuit to `[]` and the ISR prerender bakes an EMPTY `/blog` into
    every deploy (posts silently vanished sitewide; `/blog/[slug]` survived
    only via the hardcoded fallback project id in `lib/sanity.ts`). Guarded by
    `__tests__/build-env.test.ts`.
  - **`/blog` list is paginated (infinite scroll, 2026-07-14).** The ISR page
    server-renders the featured post + the first `BLOG_PAGE_SIZE` (12) grid
    cards for SEO/instant paint; the grid (`components/marketing/BlogPostGrid`,
    client) fetches further pages from `GET /api/blog/posts?offset&limit` as an
    `IntersectionObserver` sentinel nears the viewport, appending into the same
    grid. Shared projection/fetch in `lib/blog/posts.ts` (used by BOTH the page
    and the route — never re-query posts with a divergent projection). The
    route is public + unauthenticated (public content, edge-cached
    `s-maxage=3600`, no model call so no rate limit), and clamps its query
    params via `blogPageRange` before the GROQ slice. Degrades to a "Load more"
    button (also the error-retry) with no observer/JS; the sentinel unmounts at
    the last post so the footer stays reachable. The `Blog` JSON-LD still lists
    EVERY post via the lightweight `fetchBlogPostRefs`, not just page one. This
    is a marketing-only surface — web-only by design, no mobile mirror, and the
    route is NOT a consumer Server-Action mirror so the REST-parity rule
    doesn't apply.
- **The home page section order is fixed** (coach-first, as of 2026-07-10 — the
  Individuals band moved before the Final CTA and collapsed to a single-CTA
  teaser so the page ends on the primary coach CTA, not a demoted secondary
  section):
  1. Hero — "Your Clients' Real Numbers — Live, in One Dashboard." CTA `Apply
     as a Coach` (→ `/coaches/apply`), secondary `See a Live Client Dashboard →`
     (→ `/coaches/demo`)
  2. Social proof bar
  3. Problem (coach POV)
  4. How It Works (`#how-it-works`)
  5. Feature split (coach green card primary + client white card secondary —
     each side's checkmark list is clustered under 3 labeled sub-headings,
     e.g. "Live client data" / "Coaching workflow" / "Reports & compliance",
     rather than one flat list)
  6. Security
  7. Pricing — three coach tiers (`#pricing`)
  8. FAQ (9 Q, accordion, collapsed)
  9. Individuals (secondary) — a single compact CTA band ("Compound Works
     Solo Too") linking to `/pricing` for the full Base vs Plus comparison —
     NOT a duplicated two-card grid (this page already has the coach 3-card
     PricingSection above; the full grid lives only on `/pricing`)
  10. Final CTA
- **Pricing has one source of truth per audience.** Coach tiers + caps:
  `lib/coach/plans.ts` (`COACH_PLANS`, re-exported as `COACH_TIERS`). Consumer
  display: `app/(main)/_home/pricing-constants.ts` (`PRICE_MONTHLY_USD`,
  `PRICE_ANNUAL_USD`, `PRICE_ANNUAL_SAVINGS_PCT`, `TRIAL_DAYS`, plus the Plus
  tier `PRICE_PLUS_MONTHLY_USD`/`PRICE_PLUS_ANNUAL_USD`/
  `PRICE_PLUS_ANNUAL_SAVINGS_PCT`). Displayed amounts MUST match the live Paddle
  products (`PADDLE_*_PRICE_ID`). Consumer pricing is **Base $9.99/mo·$99/yr,
  Plus $16.99/mo·$169/yr** (2026-06-24 repricing + Plus launch); the `/pricing`
  Individuals block is a Base vs Plus two-card grid and the in-app
  `/app/settings/billing` wall offers both tiers. See
  [subscriptions-and-billing.md](subscriptions-and-billing.md).
- **Client-billing copy describes sponsored seats (2026-06-12 repricing).** Every
  marketing surface that explains how clients pay (home/pricing/for-coaches FAQs +
  pricing footnotes, contact FAQ, help "Billing and Subscription" article) says:
  coach plans include sponsored client seats (10/30/50 by tier) that cover the
  client's subscription ("they never see a bill"), extra seats are $10/mo, an
  unsponsored client self-pays $9.99/mo ($99/yr), and a lapsed sponsorship has a
  14-day grace window. The old "each client pays $9.99/mo, billed to their own
  account" framing is retired — never reintroduce it as the default story. Tier
  cards on all three pricing grids show "<n> sponsored client seats included" from
  `includedSponsoredSeats` in `COACH_PLANS`.
- **All `[PLACEHOLDER: …]` markers must be resolved before launch.** Find them with
  `grep -rn "\[PLACEHOLDER" app/ components/`. Known ones: hero screenshot
  (`/images/screenshot.png` placeholder), pricing finalization notes, mobile Team
  ID / SHA-256.
- **Legal acceptance is recorded and version-pinned.** Terms / Privacy / Coach
  Agreement consent is stored on `profiles` + audited, pinned by version +
  content-hash, and re-prompted on a version bump. See memory
  `legal-acceptance-architecture`.
- **`/studio` (Sanity) is dev-only** — blocked in production.
- **`/app/*` is noindex; legal pages are linked from footer + login.**

## Marketing routes

`/`, `/about`, `/pricing`, `/for-coaches`, `/coaches` (PUBLIC coach directory
— added 2026-07-07, growth WS-10/D3a: lists approved + `is_accepting_clients`
coaches WITH a `public_slug`, the same consent that indexes their `/c/[slug]`
page — a paused coach drops off both together; ItemList JSON-LD; the gated
in-app `/app/find-a-coach` directory stays separate), `/coaches/apply`,
`/coaches/demo`, `/coaches/toolkit` + `/coaches/toolkit/kit` (added 2026-07-09
— coach lead magnet, see §Gated resources below; the `/kit` content page is
noindex and stays out of the sitemap),
`/contact`, `/newsletter`, `/blog` + `/blog/[slug]`, `/resources`
(+ `debt-payoff-calculator`, `loan-calculators`, `rent-vs-buy`,
`compound-interest-calculator` — added 2026-07-07, growth WS-2; math in
`lib/calculators/compound-interest.ts`, FAQPage JSON-LD mirrors the visible
FAQ), `/tools` + `/tools/50-30-20-calculator` + `/tools/budget-method-quiz`
(added 2026-07-09 — see §Free interactive tools below;
`/tools/debt-payoff-calculator` also exists but ONLY as a 308
`permanentRedirect` to the canonical `/resources/debt-payoff-calculator`, so
it stays out of the sitemap), `/compare` + `/compare/[ynab|monarch|mint|everydollar|copilot]` (added
2026-07-07, growth WS-3; EveryDollar + Copilot added 2026-07-08 — content in
`app/(main)/compare/data.ts` under its HONESTY RULES header:
Compound claims must match the shipped product per docs/competitive-matrix.md,
competitor claims hedged with an as-of date + trademark/pricing disclaimer,
and every page keeps a real "choose them if" concession; FAQPage JSON-LD
mirrors the visible FAQ), `/budgeting-methods` +
`/budgeting-methods/[zero-based|envelope|50-30-20|pay-yourself-first]`
(added 2026-07-08, SEO audit — one indexable landing page per client-facing
budget method, data in `app/(main)/budgeting-methods/data.ts`; copy sourced
from [budget-methods.md](budget-methods.md) and `lib/budget-methods/types.ts`
display names; methodology-neutral, the trademarked "Plan Ahead Method" name
NEVER appears — the mid method is called by its client-facing name "Three
Buckets" and has no dedicated page), `/help` + `/help/[slug]`, `/signup`,
`/login`.

**Metadata conventions (2026-07-08 SEO audit — enforce on new marketing
pages):** the root layout's title template appends `" | Make It Compound"`, so
page titles must NOT repeat the brand and the full rendered title stays ≤60
chars; meta descriptions 140–155 chars. A page-level `openGraph` object
REPLACES (never merges with) the root layout's, so any page that declares one
MUST carry `images` (`/og-image.png` 1200×630), `siteName`, and `url` itself.
All JSON-LD goes through `components/seo/JsonLd` (escaping-safe) — never a
hand-rolled `<script type="application/ld+json">`. Note: Google deprecated FAQ
rich results (2026-05), so FAQPage JSON-LD is kept for consistency/Bing/AI-search
only — don't prioritize it on new pages.

The sitemap (`app/sitemap.ts`) carries every route above plus the legal/trust
pages, all `/help/[slug]` articles (from `ARTICLES`), the compare pages
(derived from `COMPARISON_SLUGS` so new entries can't drift), and the public
coach pages (`/c/[slug]` — approved AND accepting only, mirroring that page's
robots rule; D1-queried at request time, failures logged). `sitemap.ts` and
the robots route are both `force-dynamic` — ENVIRONMENT and the D1 binding only
exist in the worker at request time, and a statically-baked sitemap silently
ships zero coach pages forever (2026-07-08 fix). robots.txt is served by the
custom route handler `app/robots.txt/route.ts` (NOT the typed `app/robots.ts`
metadata convention — replaced 2026-07-23 because `MetadataRoute.Robots` cannot
emit the Content-Signal directive; the disallow list and env behavior are
unchanged and pinned by `__tests__/app/agent-discovery.test.ts` +
`e2e/tests/seo.spec.ts`). It serves disallow-all whenever ENVIRONMENT is set
and ≠ production, so the dev worker can never be indexed again (Google had
indexed dev.makeitcompound.com and surfaced it for branded queries while prod
was absent).

## Agent discovery (2026-07-23)

Machine-readable discovery surfaces for AI agents/crawlers, added off the
isitagentready.com audit. Invariants:

- **Content Signals in robots.txt** (`app/robots.txt/route.ts`): the prod
  rules carry `Content-Signal: search=yes, ai-input=yes, ai-train=no`
  (contentsignals.org) — search indexing and AI-answer grounding welcome,
  AI training opted out. Changing the policy is a business decision, not a
  refactor — keep the explanatory `#` comment block in sync with the values.
- **RFC 9727 API catalog** at `/.well-known/api-catalog` — a ROUTE HANDLER
  (`app/well-known/api-catalog/route.ts`, reached via a `next.config.ts`
  rewrite), NOT a `public/` static file: OpenNext serves `public/` assets from
  the Cloudflare asset layer where `headers()` rules never apply, so an
  extensionless static file ships with no Content-Type (found live
  2026-07-23 — the same bug was silently stripping `application/json` from
  `apple-app-site-association`, now also a route handler; see
  `public/.well-known/README.md`). It honestly describes `/api/*` as a
  first-party authenticated surface (service-doc → `/help`, status →
  status.makeitcompound.com); there is no public OpenAPI, so no
  `service-desc` — don't invent one.
- **RFC 8288 Link header on the homepage** (`agentDiscoveryLink` in
  `next.config.ts`): IANA-registered relations only (`api-catalog`, `help`,
  `terms-of-service`, `privacy-policy`, `status`).
- **Cloudflare Markdown for Agents** is ON zone-wide (the `content_converter`
  zone setting, enabled via API 2026-07-23): a request with
  `Accept: text/markdown` gets the HTML converted to markdown at the edge
  (`Content-Type: text/markdown`, `x-markdown-tokens`). Zone config, not
  code — survives deploys; flip off via the same setting if it misbehaves.
- **Deliberate non-goals** (nothing to advertise / out of scope — don't add
  without a product change): OAuth/OIDC discovery + auth.md (no third-party
  API auth; Supabase is the IdP), MCP server card + agent-skills index (no
  MCP server), WebMCP (marketing-page JS payload for no value), DNS-AID
  (draft spec), and every agent-payment protocol (x402/MPP/UCP/ACP — on-site
  payment processing is out of scope; Paddle is MoR).
- **Bot-protection tradeoff:** Super Bot Fight Mode challenges unverified
  automated clients (bare curl / unknown scanners) site-wide, so audit
  checkers may report 403s even though verified AI bots (`sbfm_verified_bots:
  allow`) and browser-UA agents pass. Loosening SBFM to satisfy a checker is
  a security decision — don't do it casually.

Legal/trust pages: `/terms`, `/privacy`, `/cookies`, `/disclaimer`, `/dpa`,
`/subprocessors`, `/security`.

## Live-chat widget (HubSpot, 2026-07-13; facade 2026-07-14)

`components/marketing/HubSpotChat.tsx` mounts the HubSpot Conversations
widget (portal `NEXT_PUBLIC_HUBSPOT_PORTAL_ID`, na2 hublet) on exactly four
high-intent marketing pages: the homepage, `/pricing`, `/contact`, and
`/for-coaches`. Invariants:

- **Marketing zone ONLY.** Never mount it in the `(main)` layout or root
  layout (blog/help/legal stay script-free for CWV — the PaddleRetainScripts
  lesson), and never inside the authenticated `/app`/`/coach` portal — chat
  there would link app identities to HubSpot contacts (fresh privacy review
  required) and trigger the web↔mobile parity rule. Marketing site is
  web-only by design — no mobile mirror.
- **Click-to-load facade (2026-07-14, replaced the `lazyOnload` loader).**
  The page renders only a static brand-styled launcher button; the
  hs-scripts loader (and its chained secondary scripts) is injected on FIRST
  CLICK, then the widget opens (`widget.load({ widgetOpen: true })` via
  `hsConversationsOnReady`) and the facade unmounts. Visitors who never
  click load zero HubSpot bytes — including HubSpot page-view/contact
  tracking, a DELIBERATE tradeoff (chat is the only thing these pages use
  HubSpot for; don't "fix" the missing analytics by restoring an eager
  loader). `loadImmediately: false` prevents a double launcher; on SPA
  navigation after a load, the mount effect detects the injected loader and
  the facade stands down (HubSpot's own launcher persists). Still no literal
  script tag in the HTML — nothing greps the raw HTML for it, unlike the
  Paddle snippet.
- **Unset portal id = widget off** — the per-env kill switch. The var is
  build-time-inlined, so it lives in `.env.build.{prod,dev}` AND
  wrangler.jsonc (guarded by `__tests__/build-env.test.ts`).
- **HubSpot's host families are allowlisted in [lib/csp.ts](../lib/csp.ts)**
  (script/img/connect/frame/font). The marketing CSP tier has no
  strict-dynamic, so those host entries are load-bearing — a new blocked
  HubSpot host surfaces at `/api/csp-report` and gets added there.
- **Vendor is registered** on `/subprocessors`, the Cookie Policy, ISMS-06
  RoPA §4, ISMS-07 supplier register, and SOC 2 vendor risk register §2.12 —
  changes to what the widget collects update all of these in the same change.

## Gated resources & member testimonials (2026-07-07, growth WS-11)

- **Email-gated lead magnet.** The Family Budget Starter Kit
  (`/public/resources/Make_It_Compound_Family_Budget_Starter_Kit.xlsx` —
  previously orphaned, linked nowhere) is offered via a featured callout on
  `/resources`: `NewsletterSignup variant="bare"` posts to `/api/subscribe`
  with `resource: "family-budget-starter-kit"` (schema-allowlisted). After the
  normal capture (Turnstile + rate limits + Resend contact), the route emails
  the download link via `trackedSend` (best-effort — a send failure never
  fails the capture) AND returns `downloadUrl` for the immediate in-page
  button. SOFT gate by design: the file URL stays public; capture is the
  point, not DRM. New gated resources = add to the schema enum + the route's
  `GATED_RESOURCES` map. All other resources stay open downloads.
- **Coach Onboarding Kit lead magnet (2026-07-09).** `/coaches/toolkit` is a
  landing page pitching "The Financial Coach's Client Onboarding Kit" (AFC /
  Ramsey-trained / independent coaches) with a name+email capture
  (`components/marketing/ToolkitSignupForm.tsx`, client) that posts to the
  SAME `POST /api/subscribe` route — no new endpoint, so it inherits the full
  defense-in-depth stack (Turnstile, per-IP + per-email rate limits, edge
  rule) and the best-effort/no-op-when-unconfigured Resend behavior. The
  contact is stamped `audience="coach"` + `signup_source="coach-toolkit"`
  (+ `firstName`) and opted into the Newsletter topic like every other
  capture. On success the form links to `/coaches/toolkit/kit` — the full kit
  content rendered as an ungated, **noindex** (robots metadata; absent from
  the sitemap), print-friendly page (`print:` variants + a page-scoped
  `@media print` rule hiding the site chrome): a 20-question client intake
  questionnaire, a 60-minute first-session agenda, and an 8-question
  budget-method fit quiz mapping to envelope / zero-based / 50-30-20 /
  pay-yourself-first. SOFT gate like the starter kit — the kit URL is public;
  capture is the point. Content is methodology-neutral; the landing page's
  Compound-for-Coaches tie-in section mentions the trademarked "Plan Ahead
  Method" once (allowed — coach-facing marketing, not client UI/email); the
  kit page itself keeps the product to a single footer CTA. Marketing site is
  web-only by design — no mobile mirror.
  - **Nurture drip (2026-07-09).** A toolkit capture ALSO enrolls the lead in
    the 5-email nurture sequence (day 0/3/7/14/21; copy source
    `outreach/templates/nurture-sequence.md`, HTML bodies
    `lib/email/templates/coach-nurture.ts`) — implemented entirely in-product
    on Resend, no Kit/external ESP. The subscribe route upserts
    `coach_nurture_enrollments` (compound-audit, migration 0125) via
    `enrollCoachNurtureLead` (`lib/marketing/nurture.ts`) — **best-effort**
    (never fails the capture) and **idempotent**: re-signup of an existing
    lead — including one who unsubscribed or completed — NEVER re-enrolls or
    restarts the sequence. The consumer worker's daily `runCoachNurtureCron`
    sends due steps through the standard EMAIL_QUEUE Resend path (dev
    suppression, bounce suppression, plan-limit gate, KV send-idempotency —
    detail in
    [background-jobs-and-workers.md](background-jobs-and-workers.md)). Tone
    contract: peer-to-peer from David, zero hard sell until email 5 (the
    Calendly ask); replies route to the admin mailbox.
  - **Lead unsubscribe (CAN-SPAM).** Every drip email carries a working
    unsubscribe: a stored 48-hex token on the enrollment row (same format as
    `profiles.unsubscribe_token`) rendered as a footer link + RFC 8058
    one-click List-Unsubscribe headers pointing at
    `/unsubscribe?token=<t>&channel=coach_nurture` — the EXISTING public
    unsubscribe route extended with a lead channel (GET + POST, strict token
    format, anti-enumeration: unknown tokens render the same confirmation).
    It stamps `unsubscribed_at` (permanent — the cron never selects the row
    again) and best-effort opts the Resend contact out of the Newsletter
    topic so dashboard broadcasts stop too.
- **Member testimonials.** Submitted at `/app/share-your-story` (linked from
  the Win-of-the-Week email; Server Action + `POST /api/testimonials` mirror →
  `dbSubmitTestimonial`), one row per user (`testimonials`, migration 0121),
  publication consent is a schema-enforced checkbox (`z.literal(true)`) and
  the submit is audited. Admin reviews at `/admin/testimonials`
  (approve/reject; reject-on-approved = unpublish). The homepage
  `TestimonialsSection` renders APPROVED rows from D1 — behind the
  `NEXT_PUBLIC_SHOW_TESTIMONIALS` master flag AND a ≥3-approved floor, never
  placeholder copy. An approved row is locked from the user side (409
  `testimonial_locked`); account deletion CASCADE-removes the quote, so
  published social proof never outlives its author's consent.

## Free interactive tools (2026-07-09, `/tools` cluster)

Permanent SEO lead magnets: `/tools` (index) + `/tools/50-30-20-calculator` +
`/tools/budget-method-quiz`, all indexable and in the sitemap. Server
component pages own the SEO copy (300+ words of explainer around each
widget, metadata per the conventions above, breadcrumb/FAQ JSON-LD via
`JsonLd`); interactivity is client components in `components/calculators/`
with the pure math/scoring in `lib/calculators/` (`fifty-thirty-twenty.ts`,
`budget-method-quiz.ts`, `debt-payoff-plan.ts` — the multi-debt simulator
extracted from `DebtPayoffCalculator.tsx`; all unit-tested in
`__tests__/lib/`).

- **NO capture, by design.** Unlike the §Gated resources below, these pages
  have no email gate, no signup wall, and capture NOTHING — all math runs
  client-side, no API calls, nothing entered is stored or sent. Frictionless
  is the point (the pages even say so); the only conversion surface is a
  tasteful end-of-page CTA to `/signup` (calculators: "Compound does this
  automatically with your real transactions"; quiz result: the matched method
  is built into the app). Do not add email capture or analytics on entered
  values to these pages.
- **Debt payoff calculator is NOT duplicated.** The full avalanche-vs-snowball
  calculator already lives at `/resources/debt-payoff-calculator` (WS-2);
  `/tools/debt-payoff-calculator` is a `permanentRedirect` (308) to it so the
  two paths can't cannibalize each other in search. The `/tools` index links
  the canonical `/resources` URL directly.
- **Quiz provenance + copy rules.** The 8-question budget-method quiz is the
  consumer adaptation of the coach toolkit kit's fit quiz
  (`/coaches/toolkit/kit`): same signal, second-person copy about the
  reader's own money. Scoring: highest-count method wins; ties break toward
  the simpler method (`SIMPLICITY_ORDER`, matching the kit's scoring-key
  advice); option order is hand-varied per question so no column is always
  the same method. Results deep-link the matching `/budgeting-methods/[slug]`
  guide. Copy is methodology-neutral; the trademarked "Plan Ahead Method"
  never appears (consumer-facing — a jest guard in
  `__tests__/lib/budget-method-quiz.test.ts` enforces it for the quiz copy).
- The `/tools` index cross-links `/resources` (the other calculators),
  `/budgeting-methods`, and `/coaches/toolkit` (the coach-facing kit).
- **Web-only by design** — marketing site has no mobile mirror (see Mobile
  parity rule) and is light-only (no dark mode).

## Newsletter signup (public capture)

The marketing site captures newsletter subscribers into **Resend's marketing
layer** (Contacts + Topics — same Resend account as transactional email;
consolidated off ConvertKit 2026-06-23). This is the **unauthenticated** capture
path; the in-app newsletter/product-updates toggle in Settings → Notifications is
a separate path for signed-in users (`/api/notifications/preferences` →
`lib/marketing/audience.ts`).

- **Model (lib/marketing/audience.ts):** two Resend **Topics** —
  `Newsletter` (`RESEND_TOPIC_NEWSLETTER_ID`) + `Product Updates`
  (`RESEND_TOPIC_PRODUCT_UPDATES_ID`), both `defaultSubscription=opt_out` so
  nothing is implied — a contact is explicitly opted into exactly the channel
  they chose. Contact **properties** `audience` (consumer|coach) +
  `signup_source` carry attribution; audience **Segments** for broadcasts are
  built on the `audience` property in the Resend dashboard. Contact/topic ops
  need a FULL-ACCESS key (`RESEND_MARKETING_API_KEY`) — the transactional
  `RESEND_API_KEY` is send-only (restricted) and 401s on these endpoints.
- **One endpoint:** `POST /api/subscribe` (re-enabled 2026-06-23 after being
  disabled 2026-06-05 for lack of a caller). Validates `subscribeRequestSchema`
  (`email`, optional `firstName`, `audience: coach|consumer`, optional
  `signupSource`, optional `captchaToken`), then upserts the contact via
  `subscribeToNewsletter()` — stamps `audience`/`signup_source` + opts into the
  Newsletter topic. Returns `{ success: true }`; `unconfigured`→503,
  `error`→502 via `apiError()` (`{ error, code }`). Best-effort: no-ops
  (suppressed) on the dev worker so dev never writes the prod contact list.
- **Defended in depth** (public, email-triggering route):
  1. **Turnstile** — server-verified via `verifyTurnstileToken` (our own route,
     not a Supabase auth call, so we redeem the token). Fails closed in prod;
     skips in dev / when no site key (`captchaToken === "dev"`).
  2. **Per-IP** rate limit 10 / 15 min (KV-backed across isolates).
  3. **Per-email** rate limit 3 / 60 min (returns a silent `{ success: true }`
     so it doesn't leak that the limit triggered).
  4. **Edge rate-limit rule** for `/api/subscribe` in
     `scripts/deploy-cf-security.mjs`.
- **One UI component:** `components/marketing/NewsletterSignup.tsx` (client) —
  three variants (`footer` dark / `inline` card / `hero` band), shared capture +
  Turnstile + success/error logic. Surfaces: marketing footer, `/resources`,
  blog post pages, and the dedicated `/newsletter` landing page. (The home page
  has no signup band by design — the footer covers it, 2026-06-23.)
- **Signup opt-in (2026-06-23):** the `/signup` form has an
  **unchecked-by-default** marketing checkbox ("Send me occasional money tips
  and product news"). When ticked, the signup Server Actions
  (`requestSignupMagicLink` / `signupWithPassword`) call `subscribeToNewsletter`
  (audience `consumer`, source `signup`) after the Supabase auth call succeeds —
  server-side (the captcha is already forwarded to Supabase, so we don't redeem
  the single-use token a second time via `/api/subscribe`). Unchecked default is
  the GDPR/CASL-safe posture; never pre-check it.
- **Welcome automation (2026-06-23):** a brand-new newsletter contact (the
  `upsertContact` create path — not a re-subscribe or settings re-add) fires the
  Resend event `newsletter.subscribed` (`resend.events.send`). An **enabled
  Resend automation** ("Newsletter Welcome") triggers on that event and sends a
  published "Newsletter Welcome" template — branded, with a Resend-managed
  unsubscribe link (`{{{RESEND_UNSUBSCRIBE_URL}}}`, so it works for non-app-user
  subscribers too). Event name is fixed (one Resend account spans dev+prod).
  `setMarketingSubscription` (the toggle/unsubscribe path) deliberately does NOT
  fire the event. The event + template + automation are account resources, not
  in code; the only code dependency is the fixed event name.
- **Analytics:** success fires `newsletter_subscribed` (anonymous — metadata
  carries `audience` + `source` only, never the email).
- **Web-only by design:** the marketing site is web-only (see Mobile parity
  rule); there is no mobile equivalent of the public capture form. The signed-in
  newsletter toggle already exists on mobile via the notification-preferences
  REST mirror.
- **Legal:** the Privacy + Subprocessors pages describe Resend handling both
  transactional and marketing email + the email-footer unsubscribe link (the
  old ConvertKit cookie rows were removed from the Cookies page — the form is
  first-party, no third-party cookies).

## Content (Sanity)

- Blog + resources rendered from Sanity CMS via `next-sanity`.
- **Published-only filter (2026-07-23).** Every post-listing GROQ query
  (`lib/blog/posts.ts` list/count/refs, `/blog/[slug]` detail + related +
  static params + metadata, `app/sitemap.ts`, `/thank-you` recent posts)
  includes the shared `PUBLISHED_FILTER` fragment
  (`!defined(publishedAt) || publishedAt <= now()`, exported from
  `lib/blog/posts.ts`) so a FUTURE `publishedAt` schedules a post instead of
  publishing it instantly. Undated posts stay visible (the field is nullable —
  never tighten to a bare `publishedAt <= now()`, that silently hides them).
  The Sanity fetches carry `next: { revalidate: 3600 }` (NOT `force-cache`) so
  a scheduled post surfaces within an hour of its time arriving — the webhook
  only fires on edits — and so a webhook misfire can't freeze the sitemap/list
  forever. A new post-reading query MUST include the fragment.
- **RSS feed** — `app/feed.xml/route.ts` (RSS 2.0, published posts via
  `fetchBlogPostRefs`, edge-cached 1h, autodiscovery `<link>` via
  `alternates.types` in the root layout, revalidated by the Sanity webhook).
- **Slug renames 301, never 404 (2026-07-23).** `postType` has a `slugHistory`
  string-array field — an editor renaming a published post's slug MUST add the
  old slug there (Studio field description says so). `/blog/[slug]` resolves a
  miss against `slugHistory` (`getRedirectSlug`) and `permanentRedirect()`s to
  the current slug — in BOTH `generateMetadata` and the page body, so the 301
  status ships before streaming. Old URLs keep their backlinks/rankings.
- **Crawlable blog archive** — `/blog/page/[n]` (n ≥ 2; `/blog/page/1` 301s to
  `/blog`). The `/blog` infinite scroll fetches older posts as JSON, which
  non-JS crawlers can't follow, so `/blog` server-renders a "Browse the
  archive →" link and each archive page links prev/next — every post has a
  crawlable HTML path and receives internal link equity. Self-canonical per
  page, 1h ISR, deliberately NOT in the sitemap (posts are listed
  individually).
- **Blog internal-link authoring** — block content has an `internalLink`
  annotation ("Site page": validated site-relative `path`) alongside the
  generic URL annotation, rendered as a Next `<Link>` in `/blog/[slug]` —
  the editorial nudge to cross-link posts to calculators/methods/comparison
  pages. The Sanity webhook's zod schema ignores `markDefs`, so new
  annotation types never break indexing/revalidation.
- **Structured-data brand entity** — `lib/seo/organization.ts` exports the ONE
  canonical `Organization`/publisher JSON-LD node (logo + `sameAs` built from
  `SOCIAL_LINKS`). Pages must spread/reference it, never hand-write their own
  Organization block (pre-2026-07-23 the homepage and /about carried divergent
  hardcoded copies with no logo and wrong sameAs URLs).
- Sanity content is embedding-indexed for marketing-site semantic search
  (`bge-base-en-v1.5` + Vectorize) — see [ai-features.md](ai-features.md).
- `/api/webhooks/sanity` (shared-secret header `x-sanity-webhook-secret` =
  wrangler secret `SANITY_WEBHOOK_SECRET`; unset → route 404s, so the whole
  pipeline is dormant until the secret AND the sanity.io/manage webhook are
  configured — exact filter/projection in the route's doc comment) does two
  things per publish/update/delete (2026-07-14):
  - **On-demand ISR revalidation** — `revalidatePath` on `/blog`,
    `/blog/[slug]`, `/thank-you`, `/sitemap.xml`, `/feed.xml`, so published
    content is live in seconds instead of waiting out the ≤1h ISR window. MUST run
    best-effort-first (a Vectorize failure never blocks freshness). Depends on
    the OpenNext tag cache (`doShardedTagCache` in `open-next.config.ts` +
    `NEXT_TAG_CACHE_DO_SHARDED` DO binding, wrangler migration v2) — without a
    tag cache `revalidatePath` is a SILENT no-op; never remove one without the
    other.
  - **Vectorize auto-indexing** — upsert on create/update, delete on delete.
    The Studio's document type is `post` and MUST map to Vectorize ContentType
    `blog_post` (`CONTENT_TYPE_MAP`); before 2026-07-14 the route accepted
    only the non-existent `blog_post`/`resource`/`course` names, so real
    posts never indexed.
    **Publish-hash skip (2026-07-16):** `indexSanityContent` no-ops (zero
    model calls, zero Vectorize writes) when a sha256 of everything indexed
    for the document (chunks + title/slug/type/tier/isPremium/tags) matches
    the last stored hash — a metadata-only edit or accidental re-publish with
    no real change no longer re-embeds the whole post. Deleting clears the
    hash too, so a delete→republish always re-indexes. Full contract:
    [ai-features.md](ai-features.md) §Content chunking + snippets + answers.
- Studio at `/studio` (dev only). Sanity Studio bundles (~4 MB) never hit a
  production user route.
- **Blog search + ask (2026-07-14).** `components/marketing/BlogSearch.tsx` on
  `/blog`: debounced chunk-level semantic search (`GET /api/search` — results
  show the matching passage snippet; KV response-cached 1h per tier+query as
  of 2026-07-16, since every request that misses the cache costs an
  embedding + reranker call) plus an explicit-trigger "Ask" answer
  (`POST /api/search/answer`, Enter/button only — never per keystroke).
  Light-only, skeleton loading states, every failure degrades to the
  browsable post grid. Pipeline contract: [specs/ai-features.md](ai-features.md)
  §Content chunking + snippets + answers.
- **Branded edge error pages (2026-07-14).** Cloudflare zone Custom Pages
  `500_errors` + `1000_errors` are `customized`, snapshotted from
  `public/errors/500.html` / `public/errors/1000.html` — fully self-contained
  (inline brand CSS + inline logo SVG; NO external fetches, the pages must
  render when the worker is down) with the required `::CLOUDFLARE_ERROR_*_BOX::`
  token and a status-page link. Editing the files does NOT update the live
  pages — Cloudflare stores a snapshot; re-PUT the zone custom_pages entries
  (or re-save in dash → Custom Pages) after a deploy to re-snapshot.
  Challenge/block page types remain Cloudflare-default.

## Legal acceptance flow

1. Consent captured at signup / coach apply, recorded to `profiles` columns +
   `legal_acceptance` audit (migrations 0037, 0068 IP, 0071 UA + hash).
2. Each acceptance pins the document **version + content hash**.
3. On a version bump, the user is re-prompted at `/app/legal/reaccept` (and coaches
   for the Coach Agreement) before continuing. **Mobile mirror:** the bearer
   path can't be middleware-redirected, so `GET /api/mobile/boot` returns
   `staleLegalDocs` (same `getStaleLegalDocs` rule) and the app blocks with a
   re-accept screen in both zones; acceptance posts to
   `POST /api/legal/reaccept`. The durable write (version + hash stamp,
   profile-cache bust, audit) is shared by web action + REST route in
   [lib/legal/reaccept-write.ts](../lib/legal/reaccept-write.ts) — change it
   there, never in one surface only.

## Legal document update procedure (MUST follow on every edit)

Any substantive change to Terms, Privacy Policy, or Coach Agreement requires all
four of these steps in the same commit — omitting any one breaks the acceptance
record or leaves users on a stale acknowledged version:

1. **Edit the page** — `app/(main)/terms/page.tsx` and/or `app/(main)/privacy/page.tsx`.
2. **Bump the version** in `lib/legal/versions.ts` to today's date (`YYYY-MM-DD`).
   - Typo / formatting / non-substantive clarification → **do NOT bump**.
   - New obligation, scope change, new data use, liability change, fee change → **bump**.
   - The Coach Agreement shares the Terms file; bump `COACH_AGREEMENT_VERSION` whenever
     Section 13 of the Terms changes.
3. **Update the content hash** in `lib/legal/content.ts`:
   - Run `npm test -- --testPathPatterns=content-hash` — the failing assertion prints
     the `Received:` value. Paste it as the new `TERMS_CONTENT_HASH` / `PRIVACY_CONTENT_HASH`.
   - `COACH_AGREEMENT_CONTENT_HASH` is always aliased to `TERMS_CONTENT_HASH` (same file).
4. **Update the `LAST_UPDATED` display string** at the top of the edited page(s)
   (e.g. `const LAST_UPDATED = "June 5, 2026"`).
5. **Re-run `npm test -- --testPathPatterns=content-hash`** to confirm all 4 assertions pass.

**Why all four matter:**
- The version triggers the re-accept prompt for existing users — skipping it means
  users who already accepted never see the new terms.
- The hash is the tamper-evident proof that the stored acceptance refers to the exact
  document text. Mismatched hashes break the legal record.
- `LAST_UPDATED` is what users and regulators read on the page itself.

These files are the only source of truth — do not update version/date anywhere else.

## Edge cases & rationale

- **Coach-first is intentional** (pivot 2026-05-25). Don't reorder to lead with
  individuals.
- **Pricing drift is a launch blocker** — the pre-deployment checklist verifies the
  constants match the live Paddle products.

## Implemented by

- `app/(main)/**` — marketing + legal pages; `app/(main)/_home/**` — home sections
  + `pricing-constants.ts`
- `lib/coach/plans.ts` — coach tier source of truth
- `lib/legal/` — acceptance recording + version/hash pinning
- `sanity/`, `sanity.config.ts`, `next-sanity` — CMS
- `app/api/webhooks/sanity/route.ts` — content revalidation
- [blog-strategy.md](../blog-strategy.md),
  [re-engagement-email-strategy.md](../re-engagement-email-strategy.md) — content
  strategy

## Tests

- `__tests__/` marketing/legal suites; `e2e/` homepage + pricing + login monitors
