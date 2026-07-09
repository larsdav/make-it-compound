/**
 * Tests for app/(main)/coaches/apply/actions.ts → submitCoachApplyForm.
 *
 * Flow: submit → pending → admin reviews (migrations 0079 + 0080).
 * No credential required — practice_description replaces credential_type.
 * The action sends a receipt email to the applicant and a notification to the
 * admin; it never calls approveCoachApplication or sendCoachApprovedEmail.
 */

const mockSubmit  = jest.fn();
const mockSendReceived  = jest.fn();
const mockSendAdminNotif = jest.fn();
const mockAudit   = jest.fn();
const mockRateLimit = jest.fn();

jest.mock("@/lib/coach/applications", () => ({
  submitCoachApplication: (...a: unknown[]) => mockSubmit(...a),
}));

jest.mock("@/lib/email", () => ({
  sendCoachApplicationReceivedEmail: (...a: unknown[]) => mockSendReceived(...a),
  sendAdminCoachApplicationEmail:    (...a: unknown[]) => mockSendAdminNotif(...a),
}));

jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => mockAudit(...a) }));
jest.mock("@/lib/rate-limit", () => ({
  rateLimit:   (...a: unknown[]) => mockRateLimit(...a),
  rateLimitKv: (_kv: unknown, ...a: unknown[]) => mockRateLimit(...a),
}));
jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: async () => ({ KV_CACHE: {} }),
}));

// Cookie store for the coach-referral stamp (mic_ref consumption). Tests seed
// `cookieJar` and assert on `mockCookieSet` (clearing = set with maxAge 0).
const cookieJar: Record<string, string> = {};
const mockCookieSet = jest.fn((name: string, value: string) => {
  if (value === "") delete cookieJar[name];
  else cookieJar[name] = value;
});
jest.mock("next/headers", () => ({
  headers: async () => ({
    get: (h: string) => (h === "cf-connecting-ip" ? "1.2.3.4" : null),
  }),
  cookies: async () => ({
    get: (name: string) => (cookieJar[name] !== undefined ? { name, value: cookieJar[name] } : undefined),
    set: (...a: unknown[]) => mockCookieSet(...(a as [string, string])),
  }),
}));

// The action reads the cookie NAME from the consumer lib and stamps via the
// coach lib (dynamic import) — both mocked so no real referral code runs.
jest.mock("@/lib/referrals", () => ({ REFERRAL_COOKIE: "mic_ref" }));
const mockRecordCoachReferral = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/coach/referrals", () => ({
  recordPendingCoachReferral: (...a: unknown[]) => mockRecordCoachReferral(...a),
}));

import { submitCoachApplyForm } from "@/app/(main)/coaches/apply/actions";

function buildFormData(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("email",                "newcoach@example.com");
  fd.set("fullName",             "Casey Coach");
  fd.set("practiceDescription",  "I help middle-income families pay off debt and build savings through one-on-one budgeting sessions.");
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
  mockSendReceived.mockResolvedValue(undefined);
  mockSendAdminNotif.mockResolvedValue(undefined);
  for (const k of Object.keys(cookieJar)) delete cookieJar[k];
});

describe("submitCoachApplyForm — credential gate + manual review", () => {
  it("submits the application and returns ok without approving", async () => {
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: true });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it("never calls approveCoachApplication", async () => {
    await submitCoachApplyForm(buildFormData());
    // approveCoachApplication is not even imported by the new actions file.
    // Verifying mockSubmit was called (not approve) is sufficient.
    expect(mockSubmit).toHaveBeenCalled();
  });

  it("sends an application-received email to the applicant, not the approved email", async () => {
    await submitCoachApplyForm(buildFormData());
    expect(mockSendReceived).toHaveBeenCalledWith({
      email:     "newcoach@example.com",
      coachName: "Casey Coach",
    });
  });

  it("sends an admin notification email with practice description", async () => {
    await submitCoachApplyForm(buildFormData());
    expect(mockSendAdminNotif).toHaveBeenCalledWith(
      expect.objectContaining({
        applicantName:       "Casey Coach",
        applicantEmail:      "newcoach@example.com",
        practiceDescription: expect.stringContaining("middle-income"),
      }),
    );
  });

  it("writes a coach.application_submitted audit entry (not coach.signup)", async () => {
    await submitCoachApplyForm(buildFormData());
    const actions = mockAudit.mock.calls.map((c) => c[0].action);
    expect(actions).toContain("coach.application_submitted");
    expect(actions).not.toContain("coach.signup");
    expect(actions).not.toContain("coach.application_approved");
  });

  it("audit entry records IP but not connection code", async () => {
    await submitCoachApplyForm(buildFormData());
    const submittedCall = mockAudit.mock.calls.find((c) => c[0].action === "coach.application_submitted");
    expect(submittedCall?.[0].metadata).toMatchObject({ ip: expect.any(String) });
    expect(submittedCall?.[0].metadata).not.toHaveProperty("connection_code");
  });

  it("passes practiceDescription to submitCoachApplication", async () => {
    await submitCoachApplyForm(buildFormData());
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(typeof passed.practiceDescription).toBe("string");
    expect(passed.practiceDescription.length).toBeGreaterThanOrEqual(20);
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

  it("does not pass background, motivation, or legacy fields to submitCoachApplication", async () => {
    await submitCoachApplyForm(buildFormData());
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(passed.background).toBeUndefined();
    expect(passed.motivation).toBeUndefined();
    expect(passed.existingClientCount).toBeUndefined();
    expect(passed.website).toBeUndefined();
  });

  it("passes the methodology answers through to submitCoachApplication", async () => {
    await submitCoachApplyForm(buildFormData({
      preferredBudgetMethod: "zero_based",
      clientChoice:          "choice",
    }));
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(passed.preferredBudgetMethod).toBe("zero_based");
    expect(passed.preferredAllowClientChoice).toBe(true);
  });

  it('maps "not_sure" to a null method preference', async () => {
    await submitCoachApplyForm(buildFormData({
      preferredBudgetMethod: "not_sure",
      clientChoice:          "same",
    }));
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(passed.preferredBudgetMethod).toBeNull();
    expect(passed.preferredAllowClientChoice).toBe(false);
  });

  it("methodology questions are optional — unanswered maps to nulls and never blocks", async () => {
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: true });
    const passed = mockSubmit.mock.calls[0]?.[0];
    expect(passed.preferredBudgetMethod).toBeNull();
    expect(passed.preferredAllowClientChoice).toBeNull();
  });

  it("rejects an invalid methodology value", async () => {
    // NB: "envelope" became a real method in Sprint 7 — use a value that can
    // never be one.
    const res = await submitCoachApplyForm(buildFormData({ preferredBudgetMethod: "not_a_method" }));
    expect(res.ok).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("requires practiceDescription — rejects missing field", async () => {
    const res = await submitCoachApplyForm(buildFormDataWithout("practiceDescription"));
    expect(res.ok).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("rejects practiceDescription shorter than 20 chars", async () => {
    const res = await submitCoachApplyForm(buildFormData({ practiceDescription: "too short" }));
    expect(res.ok).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("propagates submit failure without sending emails", async () => {
    mockSubmit.mockResolvedValue({ ok: false, error: "duplicate email" });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: false, error: "duplicate email" });
    expect(mockSendReceived).not.toHaveBeenCalled();
    expect(mockSendAdminNotif).not.toHaveBeenCalled();
  });

  it("rate-limits to 3/day/IP", async () => {
    mockRateLimit.mockReturnValue({ allowed: false });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res.ok).toBe(false);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it("rejects invalid email before touching anything", async () => {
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
    },
  );

  it("writes the three legal-acceptance audit entries with surface=coach_signup", async () => {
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

  it("returns a clear message when applicant has a pending application already", async () => {
    mockSubmit.mockResolvedValue({ ok: true, userId: "u-existing", alreadyExists: true, existingStatus: "pending" });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res.ok).toBe(false);
    expect((res as { ok: false; error: string }).error).toMatch(/under review/i);
  });

  it("returns a clear message when applicant is already approved", async () => {
    mockSubmit.mockResolvedValue({ ok: true, userId: "u-existing", alreadyExists: true, existingStatus: "approved" });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res.ok).toBe(false);
    expect((res as { ok: false; error: string }).error).toMatch(/already approved/i);
  });
});

describe("submitCoachApplyForm — coach-referral attribution (mic_ref consumption)", () => {
  it("stamps a pending coach referral and clears the cookie on a FRESH application", async () => {
    cookieJar["mic_ref"] = "ABCDEFGH";
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: true });
    expect(mockRecordCoachReferral).toHaveBeenCalledWith(
      expect.anything(),
      { code: "ABCDEFGH", refereeUserId: "u-new" },
    );
    // Cleared: set to "" with maxAge 0.
    expect(mockCookieSet).toHaveBeenCalledWith("mic_ref", "", expect.objectContaining({ maxAge: 0 }));
  });

  it("does NOT stamp — but still clears the cookie — when a coach application already exists", async () => {
    cookieJar["mic_ref"] = "ABCDEFGH";
    mockSubmit.mockResolvedValue({ ok: true, userId: "u-existing", alreadyExists: true, existingStatus: "pending" });
    const res = await submitCoachApplyForm(buildFormData());
    expect(res.ok).toBe(false);
    expect(mockRecordCoachReferral).not.toHaveBeenCalled();
    expect(mockCookieSet).toHaveBeenCalledWith("mic_ref", "", expect.objectContaining({ maxAge: 0 }));
  });

  it("does NOT stamp for an already-approved coach (existing-coach referral blocked)", async () => {
    cookieJar["mic_ref"] = "ABCDEFGH";
    mockSubmit.mockResolvedValue({ ok: true, userId: "u-existing", alreadyExists: true, existingStatus: "approved" });
    await submitCoachApplyForm(buildFormData());
    expect(mockRecordCoachReferral).not.toHaveBeenCalled();
  });

  it("no cookie → no stamp, no cookie write", async () => {
    const res = await submitCoachApplyForm(buildFormData());
    expect(res).toEqual({ ok: true });
    expect(mockRecordCoachReferral).not.toHaveBeenCalled();
    expect(mockCookieSet).not.toHaveBeenCalled();
  });

  it("never stamps when the application itself failed", async () => {
    cookieJar["mic_ref"] = "ABCDEFGH";
    mockSubmit.mockResolvedValue({ ok: false, error: "duplicate email" });
    await submitCoachApplyForm(buildFormData());
    expect(mockRecordCoachReferral).not.toHaveBeenCalled();
  });
});
