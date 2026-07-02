/**
 * DELETE /api/settings/budget/zero-based/categories/[categoryId] —
 * soft delete with the orphan-handling flow (Gap 13).
 *
 * Pins the 2026-07-01 production-readiness fix (BUD-3): the remap path calls
 * the BATCHED bucket-link orchestrator (handleBucketRemap) exactly once with
 * the full transaction-id list — never a per-transaction loop — plus the
 * stable decision codes (`transactions_mapped`, `same_category`) and the
 * delete/deactivate ordering the data layer relies on.
 */

import { NextRequest } from "next/server";

const mockEnv = { DB_CORE: { withSession: jest.fn() } };
jest.mock("@/lib/cf-context", () => ({
  getEnv:      jest.fn(() => mockEnv),
  getEnvAsync: jest.fn(async () => mockEnv),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: (...a: unknown[]) => mockGetApiUser(...a),
}));

const mockRequireBudgetOwner = jest.fn();
jest.mock("@/lib/budget-methods/household", () => ({
  requireBudgetOwner: (...a: unknown[]) => mockRequireBudgetOwner(...a),
}));

jest.mock("@/lib/db/server-session", () => ({
  openWriteSession: jest.fn((db: unknown) => db),
  flushBookmark:    jest.fn(async () => undefined),
}));

const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => mockAudit(...a) }));

const mockDbGetBudgetSetup = jest.fn();
jest.mock("@/lib/budget-methods/setup", () => ({
  dbGetBudgetSetup: (...a: unknown[]) => mockDbGetBudgetSetup(...a),
}));

const mockListCategories = jest.fn();
const mockRemap          = jest.fn();
const mockSoftDelete     = jest.fn();
const mockListMapped     = jest.fn();
const mockRollup         = jest.fn();
const mockUpdateCategory = jest.fn();
jest.mock("@/lib/budget-methods/zero-based/setup", () => ({
  dbListZeroBasedCategories:     (...a: unknown[]) => mockListCategories(...a),
  dbRemapMappings:               (...a: unknown[]) => mockRemap(...a),
  dbSoftDeleteZeroBasedCategory: (...a: unknown[]) => mockSoftDelete(...a),
  dbUpdateZeroBasedCategory:     (...a: unknown[]) => mockUpdateCategory(...a),
  listCurrentMonthMappedTxnIds:  (...a: unknown[]) => mockListMapped(...a),
  refreshZeroBasedRollup:        (...a: unknown[]) => mockRollup(...a),
}));

const mockHandleBucketRemap = jest.fn(async (..._a: unknown[]) => undefined);
const mockDeactivateLink    = jest.fn(async (..._a: unknown[]) => true);
jest.mock("@/lib/budget-methods/target-links", () => ({
  handleBucketRemap:      (...a: unknown[]) => mockHandleBucketRemap(...a),
  dbDeactivateBucketLink: (...a: unknown[]) => mockDeactivateLink(...a),
}));

const USER   = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT    = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TARGET = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MAPPED = ["t1", "t2", "t3"];

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER, email: "u@test.com" });
  mockRequireBudgetOwner.mockResolvedValue(null);
  mockDbGetBudgetSetup.mockResolvedValue({ budgetMethod: "zero_based" });
  mockListCategories.mockResolvedValue([{ id: CAT }, { id: TARGET }]);
  mockListMapped.mockResolvedValue([...MAPPED]);
  mockRemap.mockResolvedValue(MAPPED.length);
  mockSoftDelete.mockResolvedValue(true);
  mockRollup.mockResolvedValue({ incomeAssignedCents: 0 });
});

function deleteReq(body?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/settings/budget/zero-based/categories/" + CAT, {
    method:  "DELETE",
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function callDelete(body?: unknown, categoryId = CAT) {
  const { DELETE } = await import("@/app/api/settings/budget/zero-based/categories/[categoryId]/route");
  return DELETE(deleteReq(body), { params: Promise.resolve({ categoryId }) });
}

describe("DELETE /api/settings/budget/zero-based/categories/[categoryId]", () => {
  it("401 unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await callDelete({});
    expect(res.status).toBe(401);
  });

  it("409 method_mismatch when the active setup isn't zero-based", async () => {
    mockDbGetBudgetSetup.mockResolvedValue({ budgetMethod: "envelope" });
    const res = await callDelete({});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "method_mismatch" });
  });

  it("409 transactions_mapped (with count) when mapped this month and no decision given", async () => {
    const res = await callDelete({});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "transactions_mapped", count: 3 });
    expect(mockSoftDelete).not.toHaveBeenCalled();
    expect(mockRemap).not.toHaveBeenCalled();
    expect(mockHandleBucketRemap).not.toHaveBeenCalled();
  });

  it("reassignTo: remaps, runs ONE batched bucket-link remap for all ids, then deletes", async () => {
    const res = await callDelete({ reassignTo: TARGET });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted:              true,
      transactionsRemapped: 3,
      transactionsOrphaned: 0,
    });

    expect(mockRemap).toHaveBeenCalledTimes(1);
    expect(mockRemap).toHaveBeenCalledWith(mockEnv.DB_CORE, USER, MAPPED, TARGET);

    // The N+1 fix: exactly ONE batched call carrying every remapped id —
    // never one orchestrator call per transaction.
    expect(mockHandleBucketRemap).toHaveBeenCalledTimes(1);
    expect(mockHandleBucketRemap).toHaveBeenCalledWith(mockEnv, mockEnv.DB_CORE, USER, {
      method:         "zero_based",
      transactionIds: MAPPED,
      priorBucketId:  CAT,
      newBucketId:    TARGET,
    });

    expect(mockSoftDelete).toHaveBeenCalledWith(mockEnv.DB_CORE, USER, CAT);
    expect(mockDeactivateLink).toHaveBeenCalledWith(mockEnv.DB_CORE, USER, "zero_based", CAT);
    expect(mockRollup).toHaveBeenCalled();
  });

  it("400 same_category when reassigning to the deleted category itself", async () => {
    const res = await callDelete({ reassignTo: CAT });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "same_category" });
    expect(mockHandleBucketRemap).not.toHaveBeenCalled();
  });

  it("404 when the reassign target isn't an active category", async () => {
    const res = await callDelete({ reassignTo: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" });
    expect(res.status).toBe(404);
    expect(mockRemap).not.toHaveBeenCalled();
    expect(mockSoftDelete).not.toHaveBeenCalled();
  });

  it("orphan: deletes without remapping and without touching bucket links", async () => {
    const res = await callDelete({ orphan: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted:              true,
      transactionsRemapped: 0,
      transactionsOrphaned: 3,
    });
    expect(mockRemap).not.toHaveBeenCalled();
    expect(mockHandleBucketRemap).not.toHaveBeenCalled();
    expect(mockSoftDelete).toHaveBeenCalled();
  });

  it("deletes immediately when nothing is mapped this month", async () => {
    mockListMapped.mockResolvedValue([]);
    const res = await callDelete();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted:              true,
      transactionsRemapped: 0,
      transactionsOrphaned: 0,
    });
    expect(mockRemap).not.toHaveBeenCalled();
    expect(mockHandleBucketRemap).not.toHaveBeenCalled();
  });
});
