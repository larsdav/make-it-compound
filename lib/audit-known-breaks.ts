/**
 * Documented, accepted breaks in the audit_log tamper-evident hash chain.
 *
 * A break in the chain is normally a SEV-1 tamper signal (SECURITY.md §3) and
 * MUST stay loud. This registry is the ONLY sanctioned way to mark a specific,
 * already-investigated break as accepted so the daily integrity cron stops
 * false-alarming — WITHOUT rewriting any row (which would launder evidence and
 * blind us to future tampering).
 *
 * How it stays tamper-evident
 * ---------------------------
 * Each entry pins an EXACT (orphanId, deletedParentHash) pair. The verifier
 * forgives ONLY the "missing parent" condition (rule 2) for that exact pair —
 * it never forgives an in-place content edit (rule 1), and it never forgives an
 * orphan whose id OR prev_hash isn't an exact match here. Because the parent
 * hash is a random SHA-256 that uniquely identified one now-deleted row, a NEW
 * deletion orphans a row pointing at a DIFFERENT hash and still fires. Adding an
 * entry requires a code review + the incident reference below — it is not a
 * silent operation.
 *
 * INCIDENT 2026-06-08-audit-purge
 * -------------------------------
 * On 2026-06-04 (11:54–11:57Z) an out-of-band manual purge ran
 * `DELETE FROM audit_log WHERE user_id IN (...) OR target_user_id IN (...)`
 * against prod for 7 users who had filed GDPR/CCPA erasure requests. This
 * deleted those users' rows from the middle of the chain and orphaned the 5
 * UNRELATED rows below (innocent descendants of a now-erased parent). The rows
 * are intentionally left deleted to honor the erasure; the parents' content is
 * unrecoverable by design (one-way hash). The product deletion flow
 * (lib/lifecycle/deletion.ts → deleteUserD1Rows) deliberately never touches
 * audit_log — this purge bypassed it. See SECURITY.md §4 incident record.
 */

export interface KnownAuditChainBreak {
  /** The surviving orphan row whose parent was erased. */
  orphanId: string;
  /** prev_hash of the orphan == row_hash of the (now-deleted) erased parent. */
  deletedParentHash: string;
  /** Incident tag for traceability. */
  incident: string;
  /** Short human reason. */
  reason: string;
}

export const KNOWN_AUDIT_CHAIN_BREAKS: readonly KnownAuditChainBreak[] = Object.freeze([
  {
    orphanId:          "74d0dc8b-321a-4ae7-8e1b-b01d52fb6056",
    deletedParentHash: "68b00b9a15c29e71f38f97589f63736b4940520eabd7648ee92269828fd83663",
    incident:          "2026-06-08-audit-purge",
    reason:            "parent erased by GDPR/CCPA user purge 2026-06-04",
  },
  {
    orphanId:          "c844f620-db71-4432-a878-d28db5dde9ca",
    deletedParentHash: "8f1b0c258c6d5887593e3e76d89c3293784bd3b3e6196ea6deb9d346f2d10492",
    incident:          "2026-06-08-audit-purge",
    reason:            "parent erased by GDPR/CCPA user purge 2026-06-04",
  },
  {
    orphanId:          "a0b214ee-9461-468b-bda9-9108d88523c5",
    deletedParentHash: "a232ebf7f04a3f983ce79015e46b25cd9e85a77c4251ea4b085a37baa750f6a9",
    incident:          "2026-06-08-audit-purge",
    reason:            "parent erased by GDPR/CCPA user purge 2026-06-04",
  },
  {
    orphanId:          "1e01e43d-675e-4141-97c0-52d940be39ae",
    deletedParentHash: "0664bf97407d3a8a9b9e4755610be51f42caffb4aa20f46d234dd9a4ecf86009",
    incident:          "2026-06-08-audit-purge",
    reason:            "parent erased by GDPR/CCPA user purge 2026-06-04",
  },
  {
    orphanId:          "3dac08b8-a6b2-47b4-bbcc-ef5f99270a92",
    deletedParentHash: "7dc68a42d2c2434852aa2d3e5c95a69df9937501ba89514f1446bf0e8554206c",
    incident:          "2026-06-08-audit-purge",
    reason:            "parent erased by GDPR/CCPA user purge 2026-06-04",
  },
]);

/** Index for O(1) exact-pair lookup: orphanId -> accepted deletedParentHash. */
const ACCEPTED = new Map<string, string>(
  KNOWN_AUDIT_CHAIN_BREAKS.map((b) => [b.orphanId, b.deletedParentHash]),
);

/**
 * True only when `id` is a registered orphan AND `prevHash` exactly matches the
 * documented erased-parent hash. Anything else (unknown id, or a known id whose
 * prev_hash differs) is NOT forgiven — so a new break still fires.
 */
export function isDocumentedChainBreak(id: string, prevHash: string): boolean {
  return ACCEPTED.get(id) === prevHash;
}
