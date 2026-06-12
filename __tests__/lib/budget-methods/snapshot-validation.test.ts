/**
 * Gap 11 tests: snapshot-integrity validation (stale = coach removed a
 * template-origin bucket from the live template; override-origin and
 * snapshot-archived buckets are never stale) and the durable Vectorize
 * re-index job's cursor batching / KV progress / completion contract.
 */

import { templateSnapshotSchema, type SnapshotBucket } from "@/lib/budget-methods/custom/setup";
import {
  staleSnapshotBuckets,
  validateSnapshotIntegrity,
} from "@/lib/budget-methods/custom/snapshot-validation";
import {
  enqueueVectorizeReindex,
  processVectorizeReindexBatch,
  reindexProgressKey,
  REINDEX_BATCH_SIZE,
  type VectorizeReindexMessage,
} from "@/lib/budget-methods/reindex";
import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import type { Queue, KVNamespace } from "@cloudflare/workers-types";

jest.mock("@/lib/budget-methods/mapping", () => ({
  refreshTransactionEmbeddings: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: jest.fn(),
}));

import { refreshTransactionEmbeddings } from "@/lib/budget-methods/mapping";
import { ledgerForUser } from "@/lib/db/ledger";

const USER = "00000000-0000-0000-0000-000000000001";

function bucket(overrides: Partial<SnapshotBucket> = {}): SnapshotBucket {
  return {
    id:                   crypto.randomUUID(),
    name:                 "Groceries",
    description:          null,
    target_type:          "fixed_amount",
    target_value:         50_000,
    example_transactions: [],
    color_ramp:           "teal",
    sort_order:           0,
    archived:             false,
    origin:               "template",
    ...overrides,
  };
}

describe("staleSnapshotBuckets", () => {
  it("is empty when every template bucket is still live and active", () => {
    const a = bucket({ name: "A" });
    const b = bucket({ name: "B" });
    expect(staleSnapshotBuckets([a, b], [
      { id: a.id, isArchived: false },
      { id: b.id, isArchived: false },
    ])).toEqual([]);
  });

  it("flags a template-origin bucket the coach hard-deleted", () => {
    const gone = bucket({ name: "Deleted by coach" });
    const kept = bucket({ name: "Kept" });
    expect(staleSnapshotBuckets([gone, kept], [{ id: kept.id, isArchived: false }]))
      .toEqual([{ id: gone.id, name: "Deleted by coach" }]);
  });

  it("flags a template-origin bucket the coach archived", () => {
    const archived = bucket({ name: "Coach archived" });
    expect(staleSnapshotBuckets([archived], [{ id: archived.id, isArchived: true }]))
      .toEqual([{ id: archived.id, name: "Coach archived" }]);
  });

  it("never flags override-origin buckets (they exist only in the snapshot)", () => {
    const overrideAdded = bucket({ name: "Joy fund", origin: "override" });
    expect(staleSnapshotBuckets([overrideAdded], [])).toEqual([]);
  });

  it("never flags buckets already archived in the snapshot", () => {
    const snapArchived = bucket({ name: "Old bucket", archived: true });
    expect(staleSnapshotBuckets([snapArchived], [])).toEqual([]);
  });

  it("flags every bucket when the coach rebuilt the template from scratch", () => {
    const a = bucket({ name: "A" });
    const b = bucket({ name: "B" });
    const rebuilt = [{ id: crypto.randomUUID(), isArchived: false }];
    expect(staleSnapshotBuckets([a, b], rebuilt).map((s) => s.name)).toEqual(["A", "B"]);
  });
});

describe("snapshot origin backward compatibility", () => {
  it("parses pre-Gap-11 snapshots (no origin field) as template-origin", () => {
    const parsed = templateSnapshotSchema.parse({
      template_id: "t1",
      name:        "Framework",
      buckets: [{
        id: "b1", name: "Bills", target_type: "fixed_amount", target_value: 100,
      }],
      snapshot_at: new Date().toISOString(),
    });
    expect(parsed.buckets[0]!.origin).toBe("template");
  });
});

describe("validateSnapshotIntegrity", () => {
  function fakeBucketDb(rows: Array<{ id: string; is_archived: number }>): D1Queryable {
    return {
      prepare: (sql: string) => ({
        bind: () => ({
          all: async () => {
            expect(sql).toContain("FROM custom_method_buckets");
            return { results: rows };
          },
        }),
      }),
    } as unknown as D1Queryable;
  }

  it("returns valid when nothing is stale, with the stale list otherwise", async () => {
    const live = bucket({ name: "Live" });
    const stale = bucket({ name: "Stale" });
    const clientSetup = {
      id: "cs1", userId: USER, templateId: "t1", updatedAt: "",
      snapshot: { template_id: "t1", name: "F", description: null, buckets: [live, stale], snapshot_at: "" },
    };

    const ok = await validateSnapshotIntegrity(
      fakeBucketDb([{ id: live.id, is_archived: 0 }, { id: stale.id, is_archived: 0 }]),
      clientSetup,
    );
    expect(ok).toEqual({ valid: true, staleBuckets: [] });

    const bad = await validateSnapshotIntegrity(
      fakeBucketDb([{ id: live.id, is_archived: 0 }, { id: stale.id, is_archived: 1 }]),
      clientSetup,
    );
    expect(bad.valid).toBe(false);
    expect(bad.staleBuckets).toEqual([{ id: stale.id, name: "Stale" }]);
  });
});

describe("vectorize re-index job", () => {
  function fakeKv() {
    const store = new Map<string, string>();
    return {
      store,
      kv: {
        put:    async (k: string, v: string) => { store.set(k, v); },
        delete: async (k: string) => { store.delete(k); },
      } as unknown as KVNamespace,
    };
  }

  function fakeQueue() {
    const sent: unknown[] = [];
    return { sent, queue: { send: async (m: unknown) => { sent.push(m); } } as unknown as Queue<unknown> };
  }

  /** Ledger fake serving `allIds` through the module's cursor-paged query. */
  function fakeLedger(allIds: string[]) {
    (ledgerForUser as jest.Mock).mockReturnValue({
      prepare: () => ({
        bind: (...binds: unknown[]) => ({
          all: async () => {
            // (userId, limit) on the first batch; (userId, cursor, limit) after.
            const cursor = binds.length === 3 ? (binds[1] as string) : null;
            const limit  = binds[binds.length - 1] as number;
            const sorted = [...allIds].sort();
            const after  = cursor === null ? sorted : sorted.filter((id) => id > cursor);
            return { results: after.slice(0, limit).map((id) => ({ id })) };
          },
        }),
      }),
    });
  }

  function msg(overrides: Partial<VectorizeReindexMessage> = {}): VectorizeReindexMessage {
    return {
      kind: "vectorize_reindex_user",
      userId: USER,
      reason: "method_change",
      cursor: null,
      processed: 0,
      startedAt: new Date().toISOString(),
      ...overrides,
    };
  }

  beforeEach(() => {
    (refreshTransactionEmbeddings as jest.Mock).mockClear();
    (ledgerForUser as jest.Mock).mockReset();
  });

  it("enqueue seeds the KV progress record and sends the first message", async () => {
    const { kv, store } = fakeKv();
    const { queue, sent } = fakeQueue();
    await enqueueVectorizeReindex(
      { PLAID_QUEUE: queue, KV_CACHE: kv } as unknown as Pick<CompoundEnv, "PLAID_QUEUE" | "KV_CACHE">,
      USER,
      "restore",
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "vectorize_reindex_user", userId: USER, reason: "restore", cursor: null });
    expect(store.has(reindexProgressKey(USER))).toBe(true);
  });

  it("completes immediately for a user with 0 transactions", async () => {
    fakeLedger([]);
    const { kv, store } = fakeKv();
    store.set(reindexProgressKey(USER), "{}");
    const { queue, sent } = fakeQueue();

    const result = await processVectorizeReindexBatch({} as CompoundEnv, msg(), queue, kv);
    expect(result).toEqual({ done: true, processed: 0 });
    expect(sent).toHaveLength(0);
    expect(refreshTransactionEmbeddings).not.toHaveBeenCalled();
    expect(store.has(reindexProgressKey(USER))).toBe(false);
  });

  it("re-enqueues with an advanced cursor after a full batch, then finishes on the short one", async () => {
    const ids = Array.from({ length: REINDEX_BATCH_SIZE + 5 }, (_, i) => `txn-${String(i).padStart(3, "0")}`);
    fakeLedger(ids);
    const { kv, store } = fakeKv();
    const { queue, sent } = fakeQueue();

    const first = await processVectorizeReindexBatch({} as CompoundEnv, msg(), queue, kv);
    expect(first).toEqual({ done: false, processed: REINDEX_BATCH_SIZE });
    expect(sent).toHaveLength(1);
    const next = sent[0] as VectorizeReindexMessage;
    expect(next.cursor).toBe(ids[REINDEX_BATCH_SIZE - 1]);
    expect(store.get(reindexProgressKey(USER))).toContain(`"processed":${REINDEX_BATCH_SIZE}`);

    const second = await processVectorizeReindexBatch({} as CompoundEnv, next, queue, kv);
    expect(second).toEqual({ done: true, processed: ids.length });
    expect(sent).toHaveLength(1); // no further re-enqueue
    expect(store.has(reindexProgressKey(USER))).toBe(false);

    // Every id was re-stamped exactly once across the two batches.
    const stamped = (refreshTransactionEmbeddings as jest.Mock).mock.calls.flatMap((c) => c[2] as string[]);
    expect(stamped).toEqual(ids);
  });
});
