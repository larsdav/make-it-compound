/**
 * Versioned legal-document identifiers.
 *
 * Each acceptance we record on profiles (terms_version, privacy_version,
 * coach_agreement_version) stores the value of the corresponding constant
 * here. When a document materially changes, bump its version — code that
 * compares the stored value against the current one can detect users on
 * the previous version and re-prompt for acceptance.
 *
 * Bump rules:
 *   - Typo / formatting / clarification only → DO NOT bump.
 *   - Any substantive change (new obligation, scope change, new data use,
 *     liability change, fee change) → bump to today's date in YYYY-MM-DD.
 *
 * The "Last updated" strings on the rendered pages should track these
 * dates so users see the same version they're being asked to accept.
 */

// 2026-07-09: Referral Program terms added — new Terms §10c (consumer
// give-a-month/get-a-month reward on the referred user's first paid charge,
// 100% monthly / one-twelfth annual Paddle discount, no-cash-value +
// anti-abuse + prospective-modification conditions) and a coach-refers-coach
// reward clause in §13.4 referencing §10c. New benefit/obligation + fee-adjacent
// mechanics → substantive → TERMS_VERSION and COACH_AGREEMENT_VERSION (a §13
// change) both bumped. Privacy unchanged (referral attribution uses existing
// account data; no new data category/subprocessor).
// 2026-06-24 (same-day correction, no extra version bump): Terms §Access price
// updated to the live consumer price ($9.99/mo or $99/yr; was a stale $12/$120)
// and §13.4 Pro sponsored-seat allotment corrected to 50 (was 60, mismatching
// lib/coach/plans.ts). Both are factual corrections folded into today's already-
// bumped TERMS_VERSION — TERMS_CONTENT_HASH recomputed.
// 2026-06-24: household access scope reduced from up-to-6 to owner + one
// partner (2 members) — a scope change to a documented capability + the set of
// people who can access shared financial data, so substantive → Terms (§
// Household access) + Privacy (Household data) bumped. Coach Agreement (§13)
// text unchanged → COACH_AGREEMENT_VERSION not bumped (its file hash tracks the
// shared Terms file automatically).
// 2026-06-17: refund policy rewritten to MATCH Paddle's reseller Refund Policy
// verbatim-in-substance (consumer §10b + coach §13.4) after Paddle review
// flagged seller-added qualifiers — the prior unconditional 14-day full-refund
// "guarantee" is gone; policy is now Paddle's MoR model with no seller
// exceptions: non-refundable unless required by law, discretionary refunds
// within 14 days, regional statutory withdrawal rights with EXACT day windows
// (EU/EEA/CH/UK 14d, Turkey/Israel 14d, KR/BR/CN/Canada 7d, Singapore 5d),
// plus how-to-request / defects / add-ons / chargebacks / updates sections.
// Same change also names the contracting entity "Make It Compound LLC" up front
// in §1 (Paddle flagged the legal-name mismatch), and repositions the Terms as
// PURE PLATFORM: all first-party-coaching language removed (meta, §1, §2, §6
// retitled "Connecting With a Coach" with the Calendly booking / 24h
// cancellation / off-platform 1:1 carve-out deleted, §11 "our coaching
// services" → the Compound software) — Make It Compound supplies software only;
// coaching is provided solely by independent third-party coaches. §13 Coach
// Agreement (third-party coaches' own services) unchanged. Substantive → Terms
// bumped. Courses are no longer offered, so all "courses" references were
// removed from the Terms (§1/§2/§8/§11) and the Disclaimer; the Teachable
// subprocessor was removed from the Privacy Policy + Cookie Policy + Disclaimer
// (no longer used) → Privacy bumped.
// 2026-06-16: payment provider switched to Paddle as Merchant of Record /
// seller of record (Terms §10b + §13.4; Privacy subprocessor list + coach
// payment-processor sharing) — substantive (new data processor + seller of
// record + tax handling) → Terms + Privacy bumped.
// 2026-06-15: refund policy made unconditional with a 14-day window (consumer
// §10b + coach §13.4) and the contracting entity identified as "Make It
// Compound LLC" — both substantive (fee/refund + legal-entity) → Terms bumped.
// 2026-06-12: coach tier fee change ($79/$159/$299) + sponsored client seats
// added to §13.4 — substantive (fee change) → Terms + Coach Agreement bumped.
export const TERMS_VERSION           = "2026-07-09";
export const PRIVACY_VERSION         = "2026-06-24";
export const COACH_AGREEMENT_VERSION = "2026-07-09";
