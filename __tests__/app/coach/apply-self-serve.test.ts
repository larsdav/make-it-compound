/**
 * Tests for app/(main)/coaches/apply/actions.ts → submitCoachApplyForm.
 *
 * Every signup is auto-approved — no application fields, no admin review gate.
 */

const mockSubmit  = jest.fn();
const mockApprove = jest.fn();
const mockSendApproved = jest.fn();
const mockAudit   = jest.fn();
const mockRateLimit = jest.fn();

jest.mock("@/lib/coach/applications", () => ({
  submitCoachApplication:  (...a: unknown[]) => mockSubmit(...a),
  approveCoachApplication: (...a: unknown[]) => mockApprove(...a),
}));

jest.mock("@/lib/email", () => ({
  sendCoachApprovedEmail: (...a: unknown[]) => mockSendApproved(...a),
}));

jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => mockAudit(...a) }));
jest.mock("@/lib/rate-limit", () => ({
  rateLimit:   (...a: unknown[]) => mockRateLimit(...a),
  rateLimitKv: (_kv: unknown, ...a: unknown[]) => mockRateLimit(...a),
}));
jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: async () => ({ KV_CACHE: {} }),
}));

jest.mock("next/headers", () => ({
  headers: async () => ({
    get: (h: string) => (h === "cf-connecting-ip" ? "1.2.3.4" : null),
  }),
}));

import { submitCoachApplyForm } from "@/app/(main)/coaches/apply/actions";

function buildFormData(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("email",                "newcoach@example.com");
  fd.set("fullName",             "Casey Coach");
  fd.set("acceptTerms",          "on");
  fd.set("acceptPrivacy",        "on");
  fd.set("acceptCoachAgreement", "on");
  for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
  return fd;
}

function buildFormDataWithout(field: string): FormData {
  const fd = buildFormData();
  fd.delete(field);
  return fd;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRateLimit.mockReturnValue({ allowed: true });
  mockSubmit.mockResolvedValue({ ok: true, userId: "u-new" });
  mockApprove.mockResolvedValue({ ok: true, connectionCode: "MIC-ABC123" });
  mockSendApproved.mockResolvedValue(undefined);
});

describe("submitCoachApplyForm — self-serve auto-approve", () => {
  it("auto-approves and sends the welcome email on submit", async () => {
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: true });

    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(mockApprove).toHaveBeenCalledWith("u-new", "u-new");
    expect(mockSendApproved).toHaveBeenCalledWith({
      email:          "newcoach@example.com",
      coachName:      "Casey Coach",
      connectionCode: "MIC-ABC123",
    });
  });

  it("writes a coach.signup audit entry without leaking the connection code", async () => {
    await submitCoachApplyForm(buildFormData());

    const actions = mockAudit.mock.calls.map((c) => c[0].action);
    expect(actions).toContain("coach.signup");

    // The raw connection code is intentionally NOT in audit metadata — a
    // leaked audit dump shouldn't include live coach-connection codes.
    const signupCall = mockAudit.mock.calls.find((c) => c[0].action === "coach.signup");
    expect(signupCall?.[0].metadata).not.toHaveProperty("connection_code");
    expect(signupCall?.[0].metadata).toMatchObject({ ip: expect.any(String) });
  });

  it("does not write application_submitted or application_approved audit entries", async () => {
    await submitCoachApplyForm(buildFormData());

    const actions = mockAudit.mock.calls.map((c) => c[0].action);
    expect(actions).not.toContain("coach.application_submitted");
    expect(actions).not.toContain("coach.application_approved");
  });

  it("propagates submit failure without calling approve", async () => {
    mockSubmit.mockResolvedValue({ ok: false, error: "duplicate email" });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: false, error: "duplicate email" });
    expect(mockApprove).not.toHaveBeenCalled();
    expect(mockSendApproved).not.toHaveBeenCalled();
  });

  it("returns error when approve fails (no welcome email sent)", async () => {
    mockApprove.mockResolvedValue({ ok: false, error: "code-collision" });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res.ok).toBe(false);
    expect(mockSendApproved).not.toHaveBeenCalled();
  });

  it("rate-limits to 3/day/IP", async () => {
    mockRateLimit.mockReturnValue({ allowed: false });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res.ok).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockApprove).not.toHaveBeenCalled();
  });

  it("rejects invalid form data before touching anything", async () => {
    const res = await submitCoachApplyForm(buildFormData({ email: "not-an-email" }));
    expect(res.ok).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it.each(["acceptTerms", "acceptPrivacy", "acceptCoachAgreement"])(
    "refuses signup when %s is unchecked",
    async (field) => {
      const res = await submitCoachApplyForm(buildFormDataWithout(field));
      expect(res.ok).toBe(false);
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(mockApprove).not.toHaveBeenCalled();
    },
  );

  it("writes the three legal-acceptance audit entries with the current version + surface=coach_signup", async () => {
    await submitCoachApplyForm(buildFormData());

    const calls = mockAudit.mock.calls.map((c) => c[0]);
    const termsEntry = calls.find((c) => c.action === "legal.terms_accepted");
    const privEntry  = calls.find((c) => c.action === "legal.privacy_accepted");
    const coachEntry = calls.find((c) => c.action === "legal.coach_agreement_accepted");

    expect(termsEntry).toBeDefined();
    expect(privEntry).toBeDefined();
    expect(coachEntry).toBeDefined();
    for (const entry of [termsEntry, privEntry, coachEntry]) {
      expect(entry.userId).toBe("u-new");
      expect(entry.resourceType).toBe("profile");
      expect(entry.metadata.surface).toBe("coach_signup");
      expect(typeof entry.metadata.version).toBe("string");
      expect(typeof entry.metadata.accepted_at).toBe("string");
    }
  });

  it("passes acceptance payload to submitCoachApplication", async () => {
    await submitCoachApplyForm(buildFormData());
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(passed.acceptance).toBeDefined();
    expect(typeof passed.acceptance.termsVersion).toBe("string");
    expect(typeof passed.acceptance.privacyVersion).toBe("string");
    expect(typeof passed.acceptance.coachAgreementVersion).toBe("string");
    expect(typeof passed.acceptance.acceptedAt).toBe("string");
    expect(passed.acceptance).toHaveProperty("ip");
  });

  it("does not pass background, motivation, or existingClientCount to submitCoachApplication", async () => {
    await submitCoachApplyForm(buildFormData());
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(passed.background).toBeUndefined();
    expect(passed.motivation).toBeUndefined();
    expect(passed.existingClientCount).toBeUndefined();
    expect(passed.website).toBeUndefined();
  });
});
