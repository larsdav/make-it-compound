/**
 * POST /api/forecast/planned-events + DELETE .../[id] — the mobile mirrors of
 * the web createPlannedEvent/deletePlannedEvent Server Actions. Verifies:
 * auth, the shared-schema validation (impossible dates rejected), the
 * `event_cap_reached` 409, delete 404, and the audit calls.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

// Replace only the DB helpers — the validation schema must stay REAL so the
// route enforces the exact same bounds as the web Server Action.
const mockCreate = jest.fn();
const mockDelete = jest.fn();
jest.mock("@/lib/mutations/planned-events", () => {
  const actual = jest.requireActual("@/lib/mutations/planned-events");
  return {
    ...actual,
    dbCreatePlannedEvent: (...args: unknown[]) => mockCreate(...args),
    dbDeletePlannedEvent: (...args: unknown[]) => mockDelete(...args),
  };
});

import { auditAction } from "@/lib/audit";

const USER = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "a@test.com" };
const EVENT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const validBody = {
  kind: "expense",
  label: "Vet bill",
  amountCents: 25_000,
  occursOn: "2026-08-15",
  recurrence: "none",
};

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/forecast/planned-events", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function deleteReq(id: string) {
  return new NextRequest(`http://localhost/api/forecast/planned-events/${id}`, {
    method: "DELETE",
  });
}

const params = (id: string = EVENT_ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue(USER);
});

describe("POST /api/forecast/planned-events", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { POST } = await import("@/app/api/forecast/planned-events/route");
    const res = await POST(postReq(validBody));
    expect(res.status).toBe(401);
  });

  it("400 on an impossible calendar date (schema parity with the web action)", async () => {
    const { POST } = await import("@/app/api/forecast/planned-events/route");
    const res = await POST(postReq({ ...validBody, occursOn: "2026-02-30" }));
    expect(res.status).toBe(400);
  });

  it("400 on a non-positive amount", async () => {
    const { POST } = await import("@/app/api/forecast/planned-events/route");
    const res = await POST(postReq({ ...validBody, amountCents: 0 }));
    expect(res.status).toBe(400);
  });

  it("409 event_cap_reached at the planned-event ceiling", async () => {
    mockCreate.mockResolvedValue({ ok: false, code: "event_cap_reached" });
    const { POST } = await import("@/app/api/forecast/planned-events/route");
    const res = await POST(postReq(validBody));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("event_cap_reached");
  });

  it("creates, audits, and returns { id }", async () => {
    mockCreate.mockResolvedValue({ ok: true, id: EVENT_ID });
    const { POST } = await import("@/app/api/forecast/planned-events/route");
    const res = await POST(postReq(validBody));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: EVENT_ID });
    expect(mockCreate).toHaveBeenCalledWith(
      USER.id,
      env,
      expect.objectContaining({ kind: "expense", label: "Vet bill", amountCents: 25_000 }),
    );
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "planned_event.create", resourceId: EVENT_ID }),
    );
  });
});

describe("DELETE /api/forecast/planned-events/[id]", () => {
  it("401 when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { DELETE } = await import("@/app/api/forecast/planned-events/[id]/route");
    const res = await DELETE(deleteReq(EVENT_ID), params());
    expect(res.status).toBe(401);
  });

  it("400 on a non-uuid id", async () => {
    const { DELETE } = await import("@/app/api/forecast/planned-events/[id]/route");
    const res = await DELETE(deleteReq("nope"), params("nope"));
    expect(res.status).toBe(400);
  });

  it("404 when no row matched the caller's scope", async () => {
    mockDelete.mockResolvedValue({ ok: false, code: "not_found" });
    const { DELETE } = await import("@/app/api/forecast/planned-events/[id]/route");
    const res = await DELETE(deleteReq(EVENT_ID), params());
    expect(res.status).toBe(404);
  });

  it("deletes, audits with the pre-delete metadata, and returns { ok: true }", async () => {
    mockDelete.mockResolvedValue({
      ok: true,
      event: { kind: "expense", label: "Vet bill", amount_cents: 25_000 },
    });
    const { DELETE } = await import("@/app/api/forecast/planned-events/[id]/route");
    const res = await DELETE(deleteReq(EVENT_ID), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockDelete).toHaveBeenCalledWith(USER.id, env, EVENT_ID);
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action:   "planned_event.delete",
        metadata: { kind: "expense", label: "Vet bill", amount_cents: 25_000 },
      }),
    );
  });
});
