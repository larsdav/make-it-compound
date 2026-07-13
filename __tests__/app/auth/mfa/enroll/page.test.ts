/**
 * Guard logic for the MFA enrollment page.
 *
 * The critical regression covered here: after a user removes their
 * authenticator, the session JWT keeps a stale `currentLevel: "aal2"` for the
 * rest of its life. The page must decide based on whether a VERIFIED factor
 * actually exists (`nextLevel === "aal2"`), NOT on `currentLevel` — otherwise
 * re-enrollment bounces straight back to settings and the user is stuck.
 */

export {};

const mockRedirect = jest.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});
const mockGetUser = jest.fn();
const mockGetAuthenticatorAssuranceLevel = jest.fn();

jest.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

jest.mock("@/lib/auth/server", () => ({
  getAssuranceLevelQuiet: async (sb: { auth: { mfa: { getAuthenticatorAssuranceLevel: () => unknown } } }) =>
    sb.auth.mfa.getAuthenticatorAssuranceLevel(),
  createClient: jest.fn().mockResolvedValue({
    auth: {
      getUser: () => mockGetUser(),
      mfa: { getAuthenticatorAssuranceLevel: () => mockGetAuthenticatorAssuranceLevel() },
    },
  }),
}));

jest.mock("@/lib/auth/safe-next", () => ({
  safeNextPath: (p?: string) => p ?? "/app/dashboard",
}));

// Client component — stub it so importing the page doesn't drag in the
// browser Supabase client. We only assert on redirect behaviour here.
jest.mock("@/app/(auth)/auth/mfa/enroll/MfaEnrollForm", () => ({
  __esModule: true,
  default: () => null,
}));

async function renderPage(next?: string) {
  const { default: MfaEnrollPage } = await import(
    "@/app/(auth)/auth/mfa/enroll/page"
  );
  return MfaEnrollPage({ searchParams: Promise.resolve({ next }) });
}

describe("MfaEnrollPage guard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  });

  it("redirects unauthenticated users to /login", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });

    await expect(renderPage()).rejects.toThrow("REDIRECT:/login");
  });

  it("redirects to `next` when a verified factor exists and the session is AAL2", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
    });

    await expect(renderPage("/app/settings/security")).rejects.toThrow(
      "REDIRECT:/app/settings/security",
    );
  });

  it("redirects to /auth/mfa to verify when a verified factor exists but session is AAL1", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });

    await expect(renderPage("/app/settings/security")).rejects.toThrow(
      /REDIRECT:\/auth\/mfa\?next=/,
    );
  });

  it("renders the enroll form when no verified factor exists (fresh user)", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });

    await expect(renderPage()).resolves.toBeDefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("REGRESSION: renders the enroll form when the factor was removed but the session JWT still reports a stale AAL2", async () => {
    // No verified factor (nextLevel aal1) but the session still carries
    // currentLevel aal2 — the exact post-removal state that used to bounce
    // the user back to settings.
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal1" },
    });

    await expect(renderPage("/app/settings/security")).resolves.toBeDefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});
