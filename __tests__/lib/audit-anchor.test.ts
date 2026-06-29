/**
 * External audit-chain anchoring (lib/audit.ts).
 *
 * The in-DB hash chain is tamper-evident but a whole-DB rewrite re-chains
 * consistently and would pass verifyAuditChainRows. The external anchors pin
 * historical heads in R2 so a rewrite is still caught (the pinned head vanishes
 * from the live chain). These tests cover: writing/linking anchors, the clean
 * path, the rewrite (head_missing) path, and a tampered anchor (chain break).
 */

import {
  writeAuditAnchor,
  readRecentAnchors,
  verifyAuditAnchors,
  hashAuditAnchor,
  type AuditAnchor,
} from "@/lib/audit";

const GENESIS = "0".repeat(64);

function makeR2() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string) =>
      store.has(key) ? { text: async () => store.get(key)! } : null,
    put: async (key: string, value: string) => { store.set(key, value); },
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })),
    }),
  };
}

function makeDb(opts: { head: string; count: number; present: Set<string> }) {
  return {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async <T>(): Promise<T | null> => {
          if (sql.includes("ORDER BY created_at DESC")) return { row_hash: opts.head } as T;
          if (sql.includes("COUNT(*)")) return { n: opts.count } as T;
          if (sql.includes("WHERE row_hash = ?"))
            return (opts.present.has(args[0] as string) ? { ok: 1 } : null) as T | null;
          return null;
        },
      }),
    }),
  };
}

describe("writeAuditAnchor", () => {
  it("pins the current head and links to GENESIS on the first anchor", async () => {
    const r2 = makeR2();
    const db = makeDb({ head: "h1", count: 5, present: new Set(["h1"]) });
    const a = await writeAuditAnchor(db, r2, "2026-06-01", "2026-06-01T02:00:00.000Z");
    expect(a.head).toBe("h1");
    expect(a.count).toBe(5);
    expect(a.prevAnchorHash).toBe(GENESIS);
    expect(r2.store.has("audit-anchors/2026-06-01.json")).toBe(true);
  });

  it("chains each day's anchor to the strictly-earlier prior anchor", async () => {
    const r2 = makeR2();
    const day1 = await writeAuditAnchor(makeDb({ head: "h1", count: 5, present: new Set(["h1"]) }), r2, "2026-06-01", "2026-06-01T02:00:00.000Z");
    const day2 = await writeAuditAnchor(makeDb({ head: "h2", count: 9, present: new Set(["h1", "h2"]) }), r2, "2026-06-02", "2026-06-02T02:00:00.000Z");
    expect(day2.prevAnchorHash).toBe(await hashAuditAnchor(day1));
  });

  it("is WRITE-ONCE — a same-day re-run returns the existing anchor unchanged (object lock)", async () => {
    const r2 = makeR2();
    const day1 = await writeAuditAnchor(makeDb({ head: "h1", count: 5, present: new Set(["h1"]) }), r2, "2026-06-01", "2026-06-01T02:00:00.000Z");
    const first = await writeAuditAnchor(makeDb({ head: "h2", count: 9, present: new Set() }), r2, "2026-06-02", "2026-06-02T02:00:00.000Z");
    const rerun = await writeAuditAnchor(makeDb({ head: "h2b", count: 11, present: new Set() }), r2, "2026-06-02", "2026-06-02T09:00:00.000Z");
    // The locked object is NOT overwritten — the re-run returns the first-of-day
    // anchor (head h2, not h2b), still linked to the prior day.
    expect(rerun.head).toBe("h2");
    expect(rerun.createdAt).toBe(first.createdAt);
    expect(rerun.prevAnchorHash).toBe(await hashAuditAnchor(day1));
    expect([...r2.store.keys()].filter((k) => k.includes("2026-06-02")).length).toBe(1);
  });
});

describe("verifyAuditAnchors", () => {
  async function seedAnchors(): Promise<{ r2: ReturnType<typeof makeR2>; anchors: AuditAnchor[] }> {
    const r2 = makeR2();
    await writeAuditAnchor(makeDb({ head: "h1", count: 5, present: new Set(["h1"]) }), r2, "2026-06-01", "2026-06-01T02:00:00.000Z");
    await writeAuditAnchor(makeDb({ head: "h2", count: 9, present: new Set(["h1", "h2"]) }), r2, "2026-06-02", "2026-06-02T02:00:00.000Z");
    const anchors = await readRecentAnchors(r2, 14);
    return { r2, anchors };
  }

  it("ok when every anchored head still resolves and the anchor chain links", async () => {
    const { anchors } = await seedAnchors();
    const db = makeDb({ head: "h2", count: 9, present: new Set(["h1", "h2"]) });
    const { ok, broken } = await verifyAuditAnchors(db, anchors);
    expect(ok).toBe(true);
    expect(broken).toEqual([]);
  });

  it("flags head_missing when a pinned head vanished (simulated whole-DB rewrite)", async () => {
    const { anchors } = await seedAnchors();
    // The rewritten DB no longer contains h1 — its anchored head is gone.
    const db = makeDb({ head: "h2", count: 9, present: new Set(["h2"]) });
    const { ok, broken } = await verifyAuditAnchors(db, anchors);
    expect(ok).toBe(false);
    expect(broken).toContainEqual({ date: "2026-06-01", reason: "head_missing" });
  });

  it("flags anchor_chain_break when an anchor file was edited", async () => {
    const { anchors } = await seedAnchors();
    const db = makeDb({ head: "h2", count: 9, present: new Set(["h1", "h2"]) });
    // Tamper the second anchor's back-link.
    const tampered = anchors.map((a, i) => (i === 1 ? { ...a, prevAnchorHash: "f".repeat(64) } : a));
    const { ok, broken } = await verifyAuditAnchors(db, tampered);
    expect(ok).toBe(false);
    expect(broken).toContainEqual({ date: "2026-06-02", reason: "anchor_chain_break" });
  });

  it("ignores a GENESIS-head anchor (empty log day) for the presence check", async () => {
    const r2 = makeR2();
    await writeAuditAnchor(makeDb({ head: GENESIS, count: 0, present: new Set() }), r2, "2026-06-01", "2026-06-01T02:00:00.000Z");
    const anchors = await readRecentAnchors(r2, 14);
    const db = makeDb({ head: GENESIS, count: 0, present: new Set() });
    const { ok } = await verifyAuditAnchors(db, anchors);
    expect(ok).toBe(true);
  });
});
