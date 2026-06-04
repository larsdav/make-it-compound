import { TERMS_VERSION, PRIVACY_VERSION, COACH_AGREEMENT_VERSION } from "./versions";

/**
 * Re-acceptance detection for versioned legal documents.
 *
 * When a document materially changes, its version constant in versions.ts is
 * bumped. A user whose stored acceptance points at the previous version must
 * re-accept before continuing to use the app. This module is the single source
 * of truth for "which of this user's accepted documents are now stale".
 */

export type LegalDocKey = "terms" | "privacy" | "coachAgreement";

export interface StoredLegalVersions {
  terms_version:           string | null;
  privacy_version:         string | null;
  coach_agreement_version: string | null;
}

export const LEGAL_DOC_LABELS: Record<LegalDocKey, string> = {
  terms:          "Terms & Conditions",
  privacy:        "Privacy Policy",
  coachAgreement: "Coach Agreement",
};

/**
 * Returns the documents the user previously accepted that are now superseded.
 *
 * A NULL stored version means "never recorded" — a legacy/pre-feature row, or
 * a non-coach for the Coach Agreement. We deliberately do NOT force
 * re-acceptance for NULLs here: first-time acceptance is the onboarding / coach
 * apply path's job, and treating NULL as stale would re-prompt every legacy
 * user (and every non-coach for the coach doc) on the first deploy. The gate
 * fires only for a user who accepted a specific older version and now faces a
 * newer one — the precise case the version bump is meant to catch.
 */
export function getStaleLegalDocs(v: StoredLegalVersions): LegalDocKey[] {
  const stale: LegalDocKey[] = [];
  if (v.terms_version && v.terms_version !== TERMS_VERSION) stale.push("terms");
  if (v.privacy_version && v.privacy_version !== PRIVACY_VERSION) stale.push("privacy");
  if (v.coach_agreement_version && v.coach_agreement_version !== COACH_AGREEMENT_VERSION) {
    stale.push("coachAgreement");
  }
  return stale;
}
