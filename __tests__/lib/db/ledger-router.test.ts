/**
 * Unit tests for lib/db/ledger-router.ts — the multi-shard ledger router.
 *
 * The router is the seam that lets the transactions store split across D1
 * shards. The invariants under test:
 *   - Bootstrap: an empty KV registry self-seeds the single compound-ledger
 *     shard and persists it (no TTL — the registry is permanent).
 *   - Writes ALWAYS go to the current shard, forced to the primary
 *     ("first-primary") so the user reads their own write.
 *   - readRange fans out only to shards whose date window overlaps the
 *     query range, and merges multi-shard results sorted date DESC, id DESC
 *     (the same keyset order the API's cursor pagination depends on).
 *   - An unknown binding name fails loudly — a silently-skipped shard would
 *     be invisible data loss.
 */

import { LedgerRouter, type LedgerShard } from "@/lib/db/ledger-router";
import { CacheService } from "@/lib/db/cache-service";
import { mockD1Database, mockKVNamespace, type MockD1 } from "../../../__mocks__/cfEnvMock";
import type { KVNamespace, D1Database } from "@cloudflare/workers-types";

const REGISTRY_KEY = CacheService.ledgerRegistryKey();

function shard(over: Partial<LedgerShard>): LedgerShard {
  return {
    dbName:    "compound-ledger",
    binding:   "DB_LEDGER",
    startDate: "2024-01-01",
    endDate:   null,
    isCurrent: true,
    ...over,
  };
}

function makeRouter(opts: {
  registry?: LedgerShard[] | null;
  bindings?: Record<string, MockD1>;
} = {}) {
  const kv = mockKVNamespace();
  // CacheService.get uses kv.get(key, "json") — return the parsed registry.
  kv.get.mockResolvedValue(opts.registry ?? null);
  const bindings = opts.bindings ?? { DB_LEDGER: mockD1Database() };
  const router = new LedgerRouter(
    bindings as unknown as Record<string, D1Database>,
    new CacheService(kv as unknown as KVNamespace),
  );
  return { router, kv, bindings };
}

describe("registry bootstrap", () => {
  it("seeds the single compound-ledger shard when KV is empty and persists it", async () => {
    const { router, kv } = makeRouter();
    const cur = await router.getCurrentShard();

    expect(cur).toMatchObject({ binding: "DB_LEDGER", isCurrent: true, endDate: null });
    expect(kv.put).toHaveBeenCalledWith(
      REGISTRY_KEY,
      JSON.stringify([cur]),
      // No TTL — the registry must never expire out from under the router.
      { expirationTtl: undefined },
    );
  });

  it("uses the stored registry when present and does not rewrite it", async () => {
    const stored = [
      shard({ dbName: "compound-ledger",   binding: "DB_LEDGER",   endDate: "2025-12-31", isCurrent: false }),
      shard({ dbName: "compound-ledger-2", binding: "DB_LEDGER_2", startDate: "2026-01-01", isCurrent: true }),
    ];
    const { router, kv } = makeRouter({ registry: stored });

    const cur = await router.getCurrentShard();
    expect(cur.binding).toBe("DB_LEDGER_2");
    expect(await router.listShards()).toEqual(stored);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("throws when the registry has no current shard (sealed without successor)", async () => {
    const { router } = makeRouter({
      registry: [shard({ endDate: "2025-12-31", isCurrent: false })],
    });
    await expect(router.getCurrentShard()).rejects.toThrow(/no current shard/);
  });
});

describe("write", () => {
  it("executes on the current shard via a first-primary session", async () => {
    const db = mockD1Database();
    const { router } = makeRouter({ bindings: { DB_LEDGER: db } });

    await router.write("INSERT INTO transactions (id) VALUES (?)", ["t1"]);

    expect(db.withSession).toHaveBeenCalledWith("first-primary");
    expect(db.prepare).toHaveBeenCalledWith("INSERT INTO transactions (id) VALUES (?)");
    expect(db._stmt.bind).toHaveBeenCalledWith("t1");
    expect(db._stmt.run).toHaveBeenCalled();
  });

  it("never writes to a sealed shard, only the current one", async () => {
    const sealed  = mockD1Database();
    const current = mockD1Database();
    const { router } = makeRouter({
      registry: [
        shard({ binding: "DB_LEDGER",   endDate: "2025-12-31", isCurrent: false }),
        shard({ binding: "DB_LEDGER_2", startDate: "2026-01-01", isCurrent: true }),
      ],
      bindings: { DB_LEDGER: sealed, DB_LEDGER_2: current },
    });

    await router.write("INSERT INTO transactions (id) VALUES (?)", ["t1"]);

    expect(current._stmt.run).toHaveBeenCalled();
    expect(sealed._stmt.run).not.toHaveBeenCalled();
  });

  it("fails loudly when the current shard's binding is missing from the Worker", async () => {
    const { router } = makeRouter({
      registry: [shard({ binding: "DB_LEDGER_99", isCurrent: true })],
    });
    await expect(router.write("INSERT", [])).rejects.toThrow(/no binding 'DB_LEDGER_99'/);
  });
});

describe("readRange", () => {
  const rows = (data: Array<{ date: string; id: string }>) => ({
    success: true,
    meta:    {},
    results: data,
  });

  it("returns [] without touching any shard when no date window overlaps", async () => {
    const db = mockD1Database();
    const { router } = makeRouter({
      registry: [shard({ startDate: "2026-01-01", isCurrent: true })],
      bindings: { DB_LEDGER: db },
    });

    const out = await router.readRange("SELECT ...", ["u1"], "2024-01-01", "2024-12-31");

    expect(out).toEqual([]);
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("queries only the single overlapping shard", async () => {
    const old = mockD1Database();
    const cur = mockD1Database();
    cur._stmt.all.mockResolvedValue(rows([{ date: "2026-03-01", id: "b" }]));
    const { router } = makeRouter({
      registry: [
        shard({ binding: "DB_LEDGER",   endDate: "2025-12-31", isCurrent: false }),
        shard({ binding: "DB_LEDGER_2", startDate: "2026-01-01", isCurrent: true }),
      ],
      bindings: { DB_LEDGER: old, DB_LEDGER_2: cur },
    });

    const out = await router.readRange("SELECT ...", ["u1"], "2026-01-01", "2026-06-01");

    expect(out).toEqual([{ date: "2026-03-01", id: "b" }]);
    expect(old.prepare).not.toHaveBeenCalled();
  });

  it("fans out across overlapping shards and merges date DESC, id DESC", async () => {
    const a = mockD1Database();
    const b = mockD1Database();
    a._stmt.all.mockResolvedValue(rows([
      { date: "2025-06-01", id: "a2" },
      { date: "2025-01-01", id: "a1" },
    ]));
    b._stmt.all.mockResolvedValue(rows([
      { date: "2026-02-01", id: "b2" },
      { date: "2025-06-01", id: "z9" }, // same date as a2 — id breaks the tie
    ]));
    const { router } = makeRouter({
      registry: [
        shard({ binding: "DB_LEDGER",   startDate: "2024-01-01", endDate: "2025-12-31", isCurrent: false }),
        shard({ binding: "DB_LEDGER_2", startDate: "2026-01-01", isCurrent: true }),
      ],
      bindings: { DB_LEDGER: a, DB_LEDGER_2: b },
    });

    const out = await router.readRange("SELECT ...", ["u1"], "2025-01-01", "2026-12-31");

    expect(out.map((r) => r.id)).toEqual(["b2", "z9", "a2", "a1"]);
  });

  it("includes a boundary day shared by both shards (inclusive overlap test)", async () => {
    const a = mockD1Database();
    const b = mockD1Database();
    a._stmt.all.mockResolvedValue(rows([]));
    b._stmt.all.mockResolvedValue(rows([]));
    const { router } = makeRouter({
      registry: [
        shard({ binding: "DB_LEDGER",   startDate: "2024-01-01", endDate: "2025-12-31", isCurrent: false }),
        shard({ binding: "DB_LEDGER_2", startDate: "2026-01-01", isCurrent: true }),
      ],
      bindings: { DB_LEDGER: a, DB_LEDGER_2: b },
    });

    // Query range ends exactly on the sealed shard's endDate — it must be hit.
    await router.readRange("SELECT ...", ["u1"], "2025-12-31", "2026-01-01");

    expect(a.prepare).toHaveBeenCalled();
    expect(b.prepare).toHaveBeenCalled();
  });
});

describe("updateRegistry", () => {
  it("replaces the in-memory registry and persists to KV", async () => {
    const { router, kv } = makeRouter({ registry: [shard({})] });
    await router.listShards(); // force initial load

    const next = [
      shard({ endDate: "2026-06-01", isCurrent: false }),
      shard({ dbName: "compound-ledger-2", binding: "DB_LEDGER_2", startDate: "2026-06-02", isCurrent: true }),
    ];
    await router.updateRegistry(next);

    expect(kv.put).toHaveBeenCalledWith(REGISTRY_KEY, JSON.stringify(next), { expirationTtl: undefined });
    const cur = await router.getCurrentShard();
    expect(cur.binding).toBe("DB_LEDGER_2");
  });
});
