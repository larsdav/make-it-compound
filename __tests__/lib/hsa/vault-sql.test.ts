/**
 * Real-SQL tests for the HSA vault (migrations 0143/0144) — the mutation
 * helpers run unmodified against an in-memory SQLite shaped like D1, with
 * the REAL core schema + migrations replayed (the TEST-1 adapter), so
 * column names, CHECK constraints, and the one-claim-per-transaction
 * partial unique index are exercised for real.
 */

import { applyAllMigrations } from "../../harness/migration-runner";
import type { D1DatabaseLike } from "../../harness/sqlite-d1-adapter";
import {
  dbCreateHsaReimbursable,
  dbUpdateHsaReimbursable,
  dbSetHsaReimbursableStatus,
  dbDeleteHsaReimbursable,
} from "@/lib/mutations/hsa";

const USER  = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TXN   = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let core: D1DatabaseLike;

beforeAll(() => {
  core = applyAllMigrations().dbs["compound-core"];
});

beforeEach(async () => {
  await core.prepare("DELETE FROM hsa_reimbursables").bind().run();
  await core.prepare("DELETE FROM profiles WHERE id = ?").bind(USER).run();
  await core.prepare("INSERT INTO profiles (id, full_name) VALUES (?, ?)").bind(USER, "Test").run();
});

const db = () => core as unknown as Parameters<typeof dbCreateHsaReimbursable>[0];

describe("hsa_reimbursables (real SQL)", () => {
  it("create → row lands with defaults (unreimbursed, timestamps)", async () => {
    const id = await dbCreateHsaReimbursable(db(), USER, null, {
      transactionId: TXN, amountCents: 12_345, serviceDate: "2026-07-01", provider: "CVS",
    });
    const row = await core.prepare("SELECT * FROM hsa_reimbursables WHERE id = ?").bind(id)
      .first<{ status: string; amount_cents: number; reimbursed_at: string | null }>();
    expect(row?.status).toBe("unreimbursed");
    expect(row?.amount_cents).toBe(12_345);
    expect(row?.reimbursed_at).toBeNull();
  });

  it("one claim per transaction — second insert on the same txn throws (partial unique index)", async () => {
    await dbCreateHsaReimbursable(db(), USER, null, {
      transactionId: TXN, amountCents: 100, serviceDate: "2026-07-01",
    });
    await expect(
      dbCreateHsaReimbursable(db(), USER, null, {
        transactionId: TXN, amountCents: 200, serviceDate: "2026-07-02",
      }),
    ).rejects.toThrow();
  });

  it("multiple MANUAL entries (NULL transaction_id) are allowed", async () => {
    await dbCreateHsaReimbursable(db(), USER, null, { amountCents: 100, serviceDate: "2026-07-01" });
    await dbCreateHsaReimbursable(db(), USER, null, { amountCents: 200, serviceDate: "2026-07-02" });
    const n = await core.prepare("SELECT COUNT(*) AS n FROM hsa_reimbursables").bind().first<{ n: number }>();
    expect(n?.n).toBe(2);
  });

  it("zero/negative amounts are rejected by the CHECK constraint", async () => {
    await expect(
      dbCreateHsaReimbursable(db(), USER, null, { amountCents: 0, serviceDate: "2026-07-01" }),
    ).rejects.toThrow();
  });

  it("status flip stamps reimbursed_at, and flipping back clears it", async () => {
    const id = await dbCreateHsaReimbursable(db(), USER, null, { amountCents: 500, serviceDate: "2026-07-01" });
    await dbSetHsaReimbursableStatus(db(), id, "reimbursed");
    let row = await core.prepare("SELECT status, reimbursed_at FROM hsa_reimbursables WHERE id = ?")
      .bind(id).first<{ status: string; reimbursed_at: string | null }>();
    expect(row?.status).toBe("reimbursed");
    expect(row?.reimbursed_at).not.toBeNull();

    await dbSetHsaReimbursableStatus(db(), id, "unreimbursed");
    row = await core.prepare("SELECT status, reimbursed_at FROM hsa_reimbursables WHERE id = ?")
      .bind(id).first<{ status: string; reimbursed_at: string | null }>();
    expect(row?.status).toBe("unreimbursed");
    expect(row?.reimbursed_at).toBeNull();
  });

  it("patch updates only provided fields", async () => {
    const id = await dbCreateHsaReimbursable(db(), USER, null, {
      amountCents: 500, serviceDate: "2026-07-01", provider: "CVS", notes: "original",
    });
    await dbUpdateHsaReimbursable(db(), id, { amountCents: 750 });
    const row = await core.prepare("SELECT amount_cents, provider, notes FROM hsa_reimbursables WHERE id = ?")
      .bind(id).first<{ amount_cents: number; provider: string; notes: string }>();
    expect(row?.amount_cents).toBe(750);
    expect(row?.provider).toBe("CVS");
    expect(row?.notes).toBe("original");
  });

  it("delete removes the row", async () => {
    const id = await dbCreateHsaReimbursable(db(), USER, null, { amountCents: 500, serviceDate: "2026-07-01" });
    await dbDeleteHsaReimbursable(db(), id);
    const row = await core.prepare("SELECT id FROM hsa_reimbursables WHERE id = ?").bind(id).first();
    expect(row).toBeNull();
  });

  it("accounts.tax_treatment CHECK rejects unknown buckets and accepts 'hsa'", async () => {
    await core.prepare(
      `INSERT INTO accounts (id, user_id, name, type, subtype, tax_treatment)
       VALUES ('acct-ok', ?, 'My HSA', 'investment', 'other', 'hsa')`,
    ).bind(USER).run();
    await expect(
      core.prepare(
        `INSERT INTO accounts (id, user_id, name, type, subtype, tax_treatment)
         VALUES ('acct-bad', ?, 'X', 'investment', 'other', 'offshore')`,
      ).bind(USER).run(),
    ).rejects.toThrow();
  });
});
