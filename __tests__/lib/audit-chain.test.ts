import crypto from "node:crypto";
import { verifyAuditChainRows, type AuditChainRow } from "@/lib/audit";
import {
  isDocumentedChainBreak,
  KNOWN_AUDIT_CHAIN_BREAKS,
} from "@/lib/audit-known-breaks";

// Re-implement the canonical payload + hash the same way lib/audit.ts does, so
// the test builds chains the verifier will accept. This also pins the
// canonical wire format — if production changes it, these tests break loudly.
const GENESIS = "0".repeat(64);

function canonical(r: Omit<AuditChainRow, "prev_hash" | "row_hash">): string {
  return JSON.stringify({
    id:            r.id,
    user_id:       r.user_id,
    action:        r.action,
    resource_type: r.resource_type,
    resource_id:   r.resource_id,
    success:       r.success,
    metadata:      r.metadata,
    created_at:    r.created_at,
  });
}

function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

function makeRow(i: number, prevHash: string): AuditChainRow {
  const base = {
    id:            `row-${i}`,
    user_id:       null,
    action:        "auth.login",
    resource_type: null,
    resource_id:   null,
    success:       1,
    metadata:      "{}",
    created_at:    `2026-01-01T00:00:0${i}.000Z`,
  };
  return { ...base, prev_hash: prevHash, row_hash: sha256Hex(canonical(base) + prevHash) };
}

function buildChain(n: number, startPrev = GENESIS): AuditChainRow[] {
  const rows: AuditChainRow[] = [];
  let prev = startPrev;
  for (let i = 0; i < n; i++) {
    const row = makeRow(i, prev);
    rows.push(row);
    prev = row.row_hash;
  }
  return rows;
}

describe("verifyAuditChainRows", () => {
  it("accepts an intact chain from genesis", async () => {
    const rows = buildChain(5);
    const { ok, broken } = await verifyAuditChainRows(rows);
    expect(ok).toBe(true);
    expect(broken).toEqual([]);
  });

  it("accepts an empty window", async () => {
    const { ok, broken } = await verifyAuditChainRows([]);
    expect(ok).toBe(true);
    expect(broken).toEqual([]);
  });

  it("detects an in-place edit of a historical row (rule 1)", async () => {
    const rows = buildChain(5);
    // Edit content but leave row_hash stale — recompute won't match.
    rows[2] = { ...rows[2]!, action: "auth.logout" };
    const { ok, broken } = await verifyAuditChainRows(rows);
    expect(ok).toBe(false);
    expect(broken).toContain("row-2");
  });

  it("detects deletion of an interior row (rule 2 — descendant orphaned)", async () => {
    const rows = buildChain(5);
    rows.splice(2, 1); // delete row-2; row-3 now points at a missing parent
    const { ok, broken } = await verifyAuditChainRows(rows);
    expect(ok).toBe(false);
    expect(broken).toContain("row-3");
  });

  it("accepts concurrent inserts whose commit order inverts their created_at order", async () => {
    // D1 read-then-write isn't serializable: two near-simultaneous inserts can
    // commit such that the row with the EARLIER created_at chained off the row
    // with the LATER created_at. Build that: row B (later ts) chains off A,
    // then row C (earlier ts than B) chains off B. Scanned created_at-ASC the
    // verifier sees C before its parent B — must NOT be flagged.
    const a = makeRow(0, GENESIS);                       // ts ...00
    const b = { ...makeRow(5, a.row_hash) };             // ts ...05, prev = A
    // C: earlier timestamp than B, but prev = B's hash (committed after B).
    const cBase = {
      id: "row-c", user_id: null, action: "plaid.webhook_received",
      resource_type: null, resource_id: null, success: 1, metadata: "{}",
      created_at: "2026-01-01T00:00:03.000Z", // earlier than B's ...05
    };
    const c: AuditChainRow = {
      ...cBase, prev_hash: b.row_hash,
      row_hash: sha256Hex(canonical(cBase) + b.row_hash),
    };
    // Window as the verifier reads it: ordered by created_at ASC → A, C, B.
    const { ok, broken } = await verifyAuditChainRows([a, c, b]);
    expect(ok).toBe(true);
    expect(broken).toEqual([]);
  });

  it("anchors the window boundary so an archived predecessor is NOT a false positive", async () => {
    // Simulate the post-archival state: the earliest surviving row's prev_hash
    // points at a row that was deleted to R2. Must still verify clean.
    const archivedPredecessorHash = sha256Hex("some-archived-row");
    const rows = buildChain(4, archivedPredecessorHash);
    const { ok, broken } = await verifyAuditChainRows(rows);
    expect(ok).toBe(true);
    expect(broken).toEqual([]);
  });
});

describe("documented chain breaks (GDPR-erasure registry)", () => {
  const entry = KNOWN_AUDIT_CHAIN_BREAKS[0]!;

  // Build an orphan row whose parent was erased: content-consistent (rule 1
  // passes) but its prev_hash points at a now-deleted parent (rule 2 would
  // normally fire). Placed at index 1 so it is NOT the window-boundary anchor.
  function makeOrphan(id: string, prevHash: string): AuditChainRow {
    const base = {
      id, user_id: null, action: "subscription.updated",
      resource_type: "subscription" as string | null, resource_id: "evt_x" as string | null,
      success: 1, metadata: "{}", created_at: "2026-05-27T13:38:00.643Z",
    };
    return { ...base, prev_hash: prevHash, row_hash: sha256Hex(canonical(base) + prevHash) };
  }

  it("isDocumentedChainBreak matches only the exact (id, prev_hash) pair", () => {
    expect(isDocumentedChainBreak(entry.orphanId, entry.deletedParentHash)).toBe(true);
    expect(isDocumentedChainBreak(entry.orphanId, "deadbeef".repeat(8))).toBe(false);
    expect(isDocumentedChainBreak("not-a-real-id", entry.deletedParentHash)).toBe(false);
  });

  it("forgives a registered orphan whose parent was erased (rule 2)", async () => {
    const anchor = makeRow(0, GENESIS); // a normal genesis-rooted row at index 0
    const orphan = makeOrphan(entry.orphanId, entry.deletedParentHash);
    const { ok, broken } = await verifyAuditChainRows([anchor, orphan]);
    expect(ok).toBe(true);
    expect(broken).toEqual([]);
  });

  it("still fires for a NEW orphan whose prev_hash is not in the registry", async () => {
    const anchor = makeRow(0, GENESIS);
    const orphan = makeOrphan(entry.orphanId, sha256Hex("a-different-deleted-parent"));
    const { ok, broken } = await verifyAuditChainRows([anchor, orphan]);
    expect(ok).toBe(false);
    expect(broken).toContain(entry.orphanId);
  });

  it("still fires when a registered orphan is itself edited in place (rule 1)", async () => {
    const anchor = makeRow(0, GENESIS);
    const orphan = makeOrphan(entry.orphanId, entry.deletedParentHash);
    // Tamper with content but leave row_hash stale — rule 1 must catch it even
    // though the (id, prev_hash) pair is registered.
    const edited = { ...orphan, action: "auth.logout" };
    const { ok, broken } = await verifyAuditChainRows([anchor, edited]);
    expect(ok).toBe(false);
    expect(broken).toContain(entry.orphanId);
  });
});
