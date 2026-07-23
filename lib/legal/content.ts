/**
 * Content-integrity hashes for each versioned legal document.
 *
 * A version string in [versions.ts](./versions.ts) tells us *which* document a
 * user accepted, but not *what it said*. To prove the exact text, we pin each
 * version to the SHA-256 of the source file that renders it. The hash is
 * recorded on the profiles row + audit_log at acceptance time, so years later
 * we can prove the precise document a user assented to (reproduce it by
 * checking out the git commit whose file hashes to the stored value).
 *
 * Why hash the rendering source file rather than a hand-written prose snapshot?
 * Zero transcription, zero drift: the .tsx page IS the document. A curated
 * text copy would risk silently diverging from what users actually see.
 *
 * The hash is over the file with line endings normalised to "\n" (so it is
 * identical on Windows dev + Linux CI regardless of git autocrlf). The
 * companion test in __tests__/lib/legal/content-hash.test.ts recomputes each
 * hash from disk and asserts it equals the constant below — so any edit to a
 * legal page fails CI until you (a) recompute the hash here AND (b) consciously
 * decide whether the change is material enough to bump the version in
 * versions.ts. That is the forcing function that keeps the stored acceptance
 * record honest.
 *
 * The Coach Agreement is Section 13 of the Terms document (same page/file), so
 * it shares the Terms file + hash by design — accepting the Coach Agreement
 * means accepting the whole Terms instrument that contains it. Its separate
 * version string is just a sub-document label.
 *
 * MAINTENANCE: when you edit a legal page, run
 *   node -e "const f=require('fs'),c=require('crypto');console.log(c.createHash('sha256').update(f.readFileSync(PATH,'utf8').replace(/\r\n/g,'\n'),'utf8').digest('hex'))"
 * and paste the result here (or just run `npm test` and copy the expected
 * value from the failing assertion).
 */

import { TERMS_VERSION, PRIVACY_VERSION, COACH_AGREEMENT_VERSION } from "./versions";

/** Repo-relative path of the file that renders each document (used by the test). */
export const TERMS_SOURCE_FILE   = "app/(main)/terms/page.tsx";
export const PRIVACY_SOURCE_FILE = "app/(main)/privacy/page.tsx";

/** SHA-256 (hex) of the rendering source file, line endings normalised to "\n". */
// 2026-07-23: recomputed after adding `openGraph.url` metadata to both pages
// (SEO fix — no change to any rendered legal text, so no version bump).
export const TERMS_CONTENT_HASH =
  "875196ad648b321f95da3e9aaf1a74ba458a26c9462f14c8fbd3e9ecfa5efaba";
export const PRIVACY_CONTENT_HASH =
  "fa29f07776031688243280d6b00f28f3fade4188d3eb8d012aa2c8d0dee08825";
/** Coach Agreement lives in the Terms page (Section 13) → same file, same hash. */
export const COACH_AGREEMENT_CONTENT_HASH = TERMS_CONTENT_HASH;

/**
 * Registry consumed by the content-hash test. Each entry ties a version to the
 * file whose normalised SHA-256 must equal the declared hash.
 */
export const LEGAL_DOCUMENTS = [
  { key: "terms",          version: TERMS_VERSION,           sourceFile: TERMS_SOURCE_FILE,   hash: TERMS_CONTENT_HASH },
  { key: "privacy",        version: PRIVACY_VERSION,         sourceFile: PRIVACY_SOURCE_FILE, hash: PRIVACY_CONTENT_HASH },
  { key: "coachAgreement", version: COACH_AGREEMENT_VERSION, sourceFile: TERMS_SOURCE_FILE,   hash: COACH_AGREEMENT_CONTENT_HASH },
] as const;
