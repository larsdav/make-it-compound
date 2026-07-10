/**
 * GDPR export purge (lib/lifecycle/export-purge.ts).
 *
 * purgeExpiredDataExports hard-deletes a data_exports row + its R2 object
 * once EXPORT_RETENTION_DAYS has passed since completion (or the request
 * time, for a row that never completed) — before this sweep shipped, the
 * download route only 410'd the LINK at 7 days and the object + row lived
 * forever.
 *
 * Guards covered:
 *   - a completed row's R2 object is deleted (both buckets) then the row;
 *   - a row with no file_url (never completed) skips the R2 delete but is
 *     still purged;
 *   - an R2-delete failure leaves the row in place for the next run to
 *     retry (never deletes the row out from under a still-orphaned object);
 *   - a D1 query failure returns zero counts rather than throwing.
 */

import { createMockEnv, mockR2 } from "../../../__mocks__/cfEnvMock";
import {
  purgeExpiredDataExports,
  EXPORT_RETENTION_DAYS,
  type ExportPurgeEnv,
} from "@/lib/lifecycle/export-purge";

function buildEnv() {
  const env = createMockEnv() as ReturnType<typeof createMockEnv> & {
    R2_PRIVATE: ReturnType<typeof mockR2>;
  };
  env.R2_PRIVATE = mockR2();
  return env;
}

function asPurgeEnv(env: ReturnType<typeof buildEnv>): ExportPurgeEnv {
  return env as unknown as ExportPurgeEnv;
}

describe("purgeExpiredDataExports", () => {
  it("deletes the R2 object from BOTH buckets, then the row, for a completed export past retention", async () => {
    const env = buildEnv();
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [{ id: "exp-1", file_url: "exports/user-1/exp-1.json" }],
      success: true,
      meta: {},
    });

    const result = await purgeExpiredDataExports(asPurgeEnv(env));

    expect(env.R2_PRIVATE.delete).toHaveBeenCalledWith(["exports/user-1/exp-1.json"]);
    expect(env.R2.delete).toHaveBeenCalledWith(["exports/user-1/exp-1.json"]);

    const deleteCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("DELETE FROM data_exports"),
    );
    expect(deleteCall).toBeDefined();
    expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith("exp-1");

    expect(result).toEqual({ scanned: 1, purged: 1, r2Deleted: 1, failed: 0 });
  });

  it("skips the R2 delete for a row with no file_url (never completed), but still purges the row", async () => {
    const env = buildEnv();
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [{ id: "exp-2", file_url: null }],
      success: true,
      meta: {},
    });

    const result = await purgeExpiredDataExports(asPurgeEnv(env));

    expect(env.R2_PRIVATE.delete).not.toHaveBeenCalled();
    expect(env.R2.delete).not.toHaveBeenCalled();
    expect(result).toEqual({ scanned: 1, purged: 1, r2Deleted: 0, failed: 0 });
  });

  it("leaves the row in place when the R2 delete throws — self-heals via retry on the next run", async () => {
    const env = buildEnv();
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [{ id: "exp-3", file_url: "exports/user-1/exp-3.json" }],
      success: true,
      meta: {},
    });
    env.R2_PRIVATE.delete.mockRejectedValueOnce(new Error("r2 unavailable"));

    const result = await purgeExpiredDataExports(asPurgeEnv(env));

    // The row DELETE must never have been issued for this row — it stays
    // for the next run to retry (a repeat R2 delete of an already-gone
    // object is a harmless no-op, so this converges).
    const deleteCall = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("DELETE FROM data_exports"),
    );
    expect(deleteCall).toBeUndefined();
    expect(result).toEqual({ scanned: 1, purged: 0, r2Deleted: 0, failed: 1 });
  });

  it("continues past one row's failure to purge the rest of the batch", async () => {
    const env = buildEnv();
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [
        { id: "exp-fail", file_url: "exports/user-1/exp-fail.json" },
        { id: "exp-ok",   file_url: null },
      ],
      success: true,
      meta: {},
    });
    env.R2_PRIVATE.delete.mockRejectedValueOnce(new Error("r2 unavailable"));

    const result = await purgeExpiredDataExports(asPurgeEnv(env));

    expect(result).toEqual({ scanned: 2, purged: 1, r2Deleted: 0, failed: 1 });
  });

  it("queries with a cutoff EXPORT_RETENTION_DAYS in the past, excluding 'processing' rows", async () => {
    const env = buildEnv();

    await purgeExpiredDataExports(asPurgeEnv(env));

    const selectCallArgs = env.DB_CORE.prepare.mock.calls.find(
      ([sql]: [string]) => sql.includes("SELECT id, file_url FROM data_exports"),
    );
    expect(selectCallArgs).toBeDefined();
    const [sql] = selectCallArgs as [string];
    expect(sql).toMatch(/status\s*!=\s*'processing'/);
    expect(sql).toMatch(/COALESCE\(completed_at,\s*requested_at\)\s*<\s*\?/);

    const cutoffArg = env.DB_CORE._stmt.bind.mock.calls[0]?.[0] as string;
    const cutoffMs = new Date(cutoffArg).getTime();
    const expectedMs = Date.now() - EXPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    expect(Math.abs(cutoffMs - expectedMs)).toBeLessThan(5_000); // within 5s
  });

  it("returns zero counts (never throws) when the D1 query itself fails", async () => {
    const env = buildEnv();
    env.DB_CORE._stmt.all.mockRejectedValueOnce(new Error("d1 unavailable"));

    await expect(purgeExpiredDataExports(asPurgeEnv(env))).resolves.toEqual({
      scanned: 0, purged: 0, r2Deleted: 0, failed: 0,
    });
  });

  it("returns zero counts when there are no candidate rows", async () => {
    const env = buildEnv();
    env.DB_CORE._stmt.all.mockResolvedValueOnce({ results: [], success: true, meta: {} });

    await expect(purgeExpiredDataExports(asPurgeEnv(env))).resolves.toEqual({
      scanned: 0, purged: 0, r2Deleted: 0, failed: 0,
    });
  });
});
