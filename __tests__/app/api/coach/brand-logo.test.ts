/**
 * POST / DELETE /api/coach/brand-logo
 *
 *   1. Auth: non-approved coach → 404 (route can't be enumerated)
 *   2. Pro gate: approved but non-Pro coach → 403, nothing written
 *   3. Security: SVG (and other non-raster) uploads are rejected → 400,
 *      so no active-content file can ever land in R2
 *   4. Happy path: Pro coach uploads a PNG → normalised to webp, stored,
 *      coach_profiles.brand_logo_r2_key updated to the new key
 *   5. DELETE clears the column for any approved coach
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

// IMAGES isn't part of the base mock env — add the transform chain the route
// uses: env.IMAGES.input(stream).transform({...}).output({...}) → result,
// then result.response().arrayBuffer().
const webpBytes = new ArrayBuffer(16);
const imagesMock = {
  input: jest.fn().mockReturnValue({
    transform: jest.fn().mockReturnThis(),
    output:    jest.fn().mockResolvedValue({
      response: () => ({ arrayBuffer: async () => webpBytes }),
    }),
  }),
};
(env as unknown as { IMAGES: unknown }).IMAGES = imagesMock;

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({ auth: { getUser: mockGetUser } }),
}));

const getCoachSubscriptionState = jest.fn();
jest.mock("@/lib/coach/billing", () => ({
  getCoachSubscriptionState: (...args: unknown[]) => getCoachSubscriptionState(...args),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn().mockResolvedValue(undefined) }));
jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));
jest.mock("@/lib/rate-limit", () => ({
  rateLimit: jest.fn(() => ({ allowed: true, resetAt: Date.now() + 3_600_000 })),
}));

const COACH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ADMIN_EMAIL = "founder@test.com";
const ORIGINAL_ADMIN_EMAIL = process.env.ADMIN_EMAIL;

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

afterAll(() => {
  process.env.ADMIN_EMAIL = ORIGINAL_ADMIN_EMAIL;
});

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  process.env.ADMIN_EMAIL = ORIGINAL_ADMIN_EMAIL;
  mockGetUser.mockResolvedValue({ data: { user: { id: COACH, email: "coach@test.com" } } });

  const stmt = env.DB_CORE._stmt;
  // Clear any leftover mockResolvedValueOnce values (clearAllMocks doesn't
  // drain the once-queue) so a short-circuited test can't leak into the next.
  stmt.first.mockReset();
  stmt.first.mockResolvedValue(null);
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

// jsdom can't round-trip a real multipart body through Request.formData(), so
// hand the route a minimal stand-in exposing only what it reads: the
// content-type header and a formData() that yields our FormData directly. This
// tests the route's own logic (type guard, Pro gate, transform, storage)
// rather than the runtime's multipart parser.
function uploadReq(file: File, contentType = "multipart/form-data; boundary=test"): NextRequest {
  // jsdom's File has no .stream(); the route pipes file.stream() into IMAGES.
  // The IMAGES mock ignores its argument, so a no-op stream is enough.
  if (typeof (file as unknown as { stream?: unknown }).stream !== "function") {
    (file as unknown as { stream: () => unknown }).stream = () => undefined;
  }
  const fd = new FormData();
  fd.append("image", file);
  return {
    headers:  { get: (k: string) => (k.toLowerCase() === "content-type" ? contentType : null) },
    formData: async () => fd,
  } as unknown as NextRequest;
}

describe("POST /api/coach/brand-logo", () => {
  it("returns 404 for a non-approved coach (route not enumerable)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // no coach_profiles row
    const { POST } = await import("@/app/api/coach/brand-logo/route");
    const res = await POST(uploadReq(new File([new Uint8Array([1])], "logo.png", { type: "image/png" })));
    expect(res.status).toBe(404);
    expect(env.R2.put).not.toHaveBeenCalled();
  });

  it("returns 403 for an approved coach who isn't on Pro", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ application_status: "approved" });
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "growth" });
    const { POST } = await import("@/app/api/coach/brand-logo/route");
    const res = await POST(uploadReq(new File([new Uint8Array([1])], "logo.png", { type: "image/png" })));
    expect(res.status).toBe(403);
    expect(env.R2.put).not.toHaveBeenCalled();
  });

  it("founder admin bypasses the Pro gate even with no active subscription", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ application_status: "approved" }) // assertApprovedCoach
      .mockResolvedValueOnce({ role: "admin", email: ADMIN_EMAIL }) // isPlatformAdminById
      .mockResolvedValueOnce({ brand_logo_r2_key: null });          // previous key lookup
    getCoachSubscriptionState.mockResolvedValue({ hasActive: false, plan: "starter" });
    const { POST } = await import("@/app/api/coach/brand-logo/route");
    const res = await POST(uploadReq(new File([new Uint8Array([1])], "logo.png", { type: "image/png" })));
    expect(res.status).toBe(200);
    expect(env.R2.put).toHaveBeenCalledTimes(1);
  });

  it("rejects SVG uploads (stored-XSS guard) with 400", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ application_status: "approved" });
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "pro" });
    const { POST } = await import("@/app/api/coach/brand-logo/route");
    const svg = new File([`<svg onload="alert(1)"></svg>`], "logo.svg", { type: "image/svg+xml" });
    const res = await POST(uploadReq(svg));
    expect(res.status).toBe(400);
    expect(env.R2.put).not.toHaveBeenCalled();
  });

  it("normalises a PNG to webp and updates brand_logo_r2_key for a Pro coach", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ application_status: "approved" }) // assertApprovedCoach
      .mockResolvedValueOnce({ brand_logo_r2_key: null });        // previous key lookup
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "pro" });
    const { POST } = await import("@/app/api/coach/brand-logo/route");
    const res = await POST(uploadReq(new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" })));
    expect(res.status).toBe(200);

    // Stored as webp, never the original mime
    expect(env.R2.put).toHaveBeenCalledTimes(1);
    const [key, , opts] = env.R2.put.mock.calls[0] as [string, unknown, { httpMetadata: { contentType: string } }];
    expect(key).toMatch(/^coach-brand-logos\/.+\.webp$/);
    expect(opts.httpMetadata.contentType).toBe("image/webp");

    // brand_logo_r2_key written, scoped to the authed coach
    const update = calls.find((c) => /UPDATE coach_profiles SET brand_logo_r2_key = \?/.test(c.sql));
    expect(update).toBeTruthy();
    expect(update!.bindings[0]).toBe(key);
    expect(update!.bindings[update!.bindings.length - 1]).toBe(COACH);
  });
});

describe("DELETE /api/coach/brand-logo", () => {
  it("clears brand_logo_r2_key for an approved coach", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ application_status: "approved" })
      .mockResolvedValueOnce({ brand_logo_r2_key: "coach-brand-logos/old.webp" });
    const { DELETE } = await import("@/app/api/coach/brand-logo/route");
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(env.R2.delete).toHaveBeenCalledWith("coach-brand-logos/old.webp");
    const update = calls.find((c) => /UPDATE coach_profiles SET brand_logo_r2_key = NULL/.test(c.sql));
    expect(update).toBeTruthy();
    expect(update!.bindings[update!.bindings.length - 1]).toBe(COACH);
  });
});
