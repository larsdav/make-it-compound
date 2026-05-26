/**
 * Tests for app/(coach)/coach/clients/[id]/action-items.actions.ts.
 *
 * Coverage:
 *   • createActionItem — unauthenticated soft error
 *   • createActionItem — non-connected coach soft error
 *   • createActionItem — admin bypass refused (read-only boundary)
 *   • createActionItem — happy path: lib insert + audit + access log + revalidate
 *   • setActionItemStatusByCoach — happy path
 *   • dismissActionItem — happy path
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

const mockGetUser    = jest.fn();
const mockAssert     = jest.fn();
const mockAudit      = jest.fn();
const mockLogAccess  = jest.fn();
const mockCreate     = jest.fn();
const mockSetStatus  = jest.fn();
const mockDismiss    = jest.fn();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: () => mockGetUser() },
  }),
}));

jest.mock("@/lib/coach/access", () => ({
  assertCoachAccess: (...args: unknown[]) => mockAssert(...args),
  logCoachAccess:    (...args: unknown[]) => mockLogAccess(...args),
}));

jest.mock("@/lib/coach/action-items", () => ({
  create:              (...args: unknown[]) => mockCreate(...args),
  setStatusByCoach:    (...args: unknown[]) => mockSetStatus(...args),
  dismissByCoach:      (...args: unknown[]) => mockDismiss(...args),
  updateByCoach:       jest.fn(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: (...args: unknown[]) => mockAudit(...args),
}));

jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: "coach-1" } } });
  mockAssert.mockResolvedValue({ ok: true, isAdminBypass: false, connectionId: "c1" });
  mockCreate.mockResolvedValue({ ok: true, id: "item-123" });
  mockSetStatus.mockResolvedValue({ ok: true });
  mockDismiss.mockResolvedValue({ ok: true });
});

import {
  createActionItem,
  setActionItemStatusByCoach,
  dismissActionItem,
} from "@/app/(coach)/coach/clients/[id]/action-items.actions";

describe("createActionItem", () => {
  it("rejects unauthenticated callers", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await createActionItem({ customerId: "client-1", title: "Cancel Hulu" });
    expect(res).toEqual({ ok: false, error: "Not signed in" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("rejects coaches with no active connection to this client", async () => {
    mockAssert.mockResolvedValue({ ok: false });
    const res = await createActionItem({ customerId: "client-1", title: "Cancel Hulu" });
    expect(res).toEqual({ ok: false, error: "Client not connected" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("refuses admin-bypass writes (read-only boundary)", async () => {
    mockAssert.mockResolvedValue({ ok: true, isAdminBypass: true });
    const res = await createActionItem({ customerId: "client-1", title: "Cancel Hulu" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/read-only/i);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it("happy path: inserts, audits, logs access, returns id", async () => {
    const res = await createActionItem({
      customerId: "client-1",
      title:      "Cancel Hulu",
      detail:     "Saves $14/mo",
      dueDate:    "2026-06-15",
    });
    expect(res).toEqual({ ok: true, id: "item-123" });
    expect(mockCreate).toHaveBeenCalledWith({
      coachId:  "coach-1",
      clientId: "client-1",
      title:    "Cancel Hulu",
      detail:   "Saves $14/mo",
      dueDate:  "2026-06-15",
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId:       "coach-1",
      action:       "coach.action_item.created",
      resourceType: "coach_action_item",
      resourceId:   "item-123",
      success:      true,
    }));
    expect(mockLogAccess).toHaveBeenCalledWith(expect.objectContaining({
      coachId:    "coach-1",
      customerId: "client-1",
      action:     "action_item.create",
    }));
  });

  it("propagates validation errors from the lib", async () => {
    mockCreate.mockResolvedValue({ ok: false, error: "Title is required" });
    const res = await createActionItem({ customerId: "client-1", title: "" });
    expect(res).toEqual({ ok: false, error: "Title is required" });
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe("setActionItemStatusByCoach", () => {
  it("writes the status and audits as completed when done", async () => {
    const res = await setActionItemStatusByCoach({ customerId: "client-1", itemId: "item-9", status: "done" });
    expect(res).toEqual({ ok: true });
    expect(mockSetStatus).toHaveBeenCalledWith("coach-1", "item-9", "done");
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: "coach.action_item.completed",
    }));
  });

  it("audits as reopened when flipping back to open", async () => {
    await setActionItemStatusByCoach({ customerId: "client-1", itemId: "item-9", status: "open" });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: "coach.action_item.reopened",
    }));
  });
});

describe("dismissActionItem", () => {
  it("dismisses + audits", async () => {
    const res = await dismissActionItem({ customerId: "client-1", itemId: "item-9" });
    expect(res).toEqual({ ok: true });
    expect(mockDismiss).toHaveBeenCalledWith("coach-1", "item-9");
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: "coach.action_item.dismissed",
    }));
  });
});
