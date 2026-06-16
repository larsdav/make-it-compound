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

// 2026-06-16: payment provider switched to Paddle as Merchant of Record /
// seller of record (Terms §10b + §13.4; Privacy subprocessor list + coach
// payment-processor sharing) — substantive (new data processor + seller of
// record + tax handling) → Terms + Privacy bumped.
// 2026-06-15: refund policy made unconditional with a 14-day window (consumer
// §10b + coach §13.4) and the contracting entity identified as "Make It
// Compound LLC" — both substantive (fee/refund + legal-entity) → Terms bumped.
// 2026-06-12: coach tier fee change ($79/$159/$299) + sponsored client seats
// added to §13.4 — substantive (fee change) → Terms + Coach Agreement bumped.
export const TERMS_VERSION           = "2026-06-16";
export const PRIVACY_VERSION         = "2026-06-16";
export const COACH_AGREEMENT_VERSION = "2026-06-12";
