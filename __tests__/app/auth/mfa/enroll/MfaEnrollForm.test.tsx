/**
 * MfaEnrollForm startEnroll cleanup logic.
 *
 * REGRESSION: auth-js's `listFactors().data.totp` is filtered to verified
 * factors only; unverified leftovers from an abandoned enrollment live solely
 * in `data.all`. If the cleanup loop scans `.totp` it never removes those
 * leftovers, and the next `enroll()` collides with the default empty friendly
 * name — "A factor with the friendly name \"\" for this user already exists".
 * These tests pin the cleanup to `.all`.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import MfaEnrollForm from "@/app/(auth)/auth/mfa/enroll/MfaEnrollForm";

const mockListFactors = jest.fn();
const mockUnenroll = jest.fn();
const mockEnroll = jest.fn();
const mockChallenge = jest.fn();
const mockVerify = jest.fn();
const mockReplace = jest.fn();

jest.mock("@/lib/auth/client", () => ({
  createClient: () => ({
    auth: {
      mfa: {
        listFactors: () => mockListFactors(),
        unenroll: (args: { factorId: string }) => mockUnenroll(args),
        enroll: (args: unknown) => mockEnroll(args),
        challenge: (args: unknown) => mockChallenge(args),
        verify: (args: unknown) => mockVerify(args),
      },
    },
  }),
}));

// Stable router reference — the real useRouter is referentially stable across
// renders, and startEnroll's useCallback depends on it. A fresh object per call
// would re-fire the enroll effect and double-count cleanup calls.
const mockRouter = { replace: mockReplace, push: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
}));

// Recovery-code issuance + display are only reached after verify; stub them so
// importing the form doesn't pull a server action into the jsdom bundle.
jest.mock("@/app/(auth)/auth/mfa/enroll/actions", () => ({
  issueRecoveryCodesAction: jest.fn(),
}));
jest.mock("@/components/auth/RecoveryCodesDisplay", () => ({
  __esModule: true,
  default: () => null,
}));

const ENROLL_OK = {
  data: {
    id: "factor-new",
    totp: { qr_code: "data:image/svg+xml;base64,abc", secret: "SECRET123" },
  },
  error: null,
};

describe("MfaEnrollForm — startEnroll cleanup", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUnenroll.mockResolvedValue({ error: null });
    mockEnroll.mockResolvedValue(ENROLL_OK);
  });

  it("unenrolls the unverified leftover found only in `.all`, then enrolls", async () => {
    // The exact reproduction: an abandoned unverified factor that auth-js hides
    // from `.totp` (verified-only) but exposes in `.all`.
    mockListFactors.mockResolvedValue({
      data: {
        all: [{ id: "factor-stale", status: "unverified", factor_type: "totp" }],
        totp: [],
      },
      error: null,
    });

    render(<MfaEnrollForm next="/app/dashboard" />);

    await waitFor(() => expect(mockEnroll).toHaveBeenCalled());

    expect(mockUnenroll).toHaveBeenCalledTimes(1);
    expect(mockUnenroll).toHaveBeenCalledWith({ factorId: "factor-stale" });
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("ignores non-totp factors and never touches verified ones", async () => {
    mockListFactors.mockResolvedValue({
      data: {
        all: [
          { id: "phone-1", status: "unverified", factor_type: "phone" },
          { id: "totp-stale", status: "unverified", factor_type: "totp" },
        ],
        totp: [],
      },
      error: null,
    });

    render(<MfaEnrollForm next="/app/dashboard" />);

    await waitFor(() => expect(mockEnroll).toHaveBeenCalled());

    expect(mockUnenroll).toHaveBeenCalledTimes(1);
    expect(mockUnenroll).toHaveBeenCalledWith({ factorId: "totp-stale" });
  });

  it("redirects to /auth/mfa and does NOT enroll when a verified factor exists", async () => {
    mockListFactors.mockResolvedValue({
      data: {
        all: [{ id: "factor-verified", status: "verified", factor_type: "totp" }],
        totp: [{ id: "factor-verified", status: "verified", factor_type: "totp" }],
      },
      error: null,
    });

    render(<MfaEnrollForm next="/app/settings/security" />);

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        "/auth/mfa?next=%2Fapp%2Fsettings%2Fsecurity",
      ),
    );

    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockEnroll).not.toHaveBeenCalled();
  });

  it("enrolls directly for a fresh user with no existing factors", async () => {
    mockListFactors.mockResolvedValue({
      data: { all: [], totp: [] },
      error: null,
    });

    render(<MfaEnrollForm next="/app/dashboard" />);

    await waitFor(() => expect(mockEnroll).toHaveBeenCalled());

    expect(mockUnenroll).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

/**
 * handleSubmit (confirm step) resilience.
 *
 * REGRESSION: the challenge/verify/issue sequence in handleSubmit was awaited
 * without a try/catch, so a thrown SDK call left `loading` true and the
 * "Confirming…" button spinning forever. Pin the recovery here.
 */
describe("MfaEnrollForm — confirm-step network resilience", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Fresh enrollment so the form reaches the QR + code-entry state.
    mockListFactors.mockResolvedValue({ data: { all: [], totp: [] }, error: null });
    mockEnroll.mockResolvedValue(ENROLL_OK);
  });

  it("recovers from a thrown challenge() instead of spinning forever", async () => {
    mockChallenge.mockRejectedValue(new Error("network down"));

    render(<MfaEnrollForm next="/app" />);

    // Wait for the code input to appear (enrollment finished).
    const input = await screen.findByPlaceholderText("000000");
    const user = userEvent.setup();
    await user.type(input, "123456");
    await user.click(screen.getByRole("button", { name: /enable two-factor/i }));

    await waitFor(() =>
      expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument(),
    );
    // Input re-enabled, not stuck behind a spinner.
    expect(screen.getByPlaceholderText("000000")).toBeEnabled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
