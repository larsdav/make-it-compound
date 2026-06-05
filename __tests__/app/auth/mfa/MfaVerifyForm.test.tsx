/**
 * MfaVerifyForm resilience.
 *
 * REGRESSION: the challenge/verify sequence was awaited without a try/catch,
 * so a thrown SDK call (network drop, Supabase 5xx) left `loading` true and
 * the form spinning forever. These tests pin: a thrown call surfaces a retry
 * message and re-enables the input, and a returned verify error is shown.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import MfaVerifyForm from "@/app/(auth)/auth/mfa/MfaVerifyForm";

const mockListFactors = jest.fn();
const mockChallenge = jest.fn();
const mockVerify = jest.fn();

jest.mock("@/lib/auth/client", () => ({
  createClient: () => ({
    auth: {
      mfa: {
        listFactors: () => mockListFactors(),
        challenge: (a: unknown) => mockChallenge(a),
        verify: (a: unknown) => mockVerify(a),
      },
    },
  }),
}));

const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));

const mockMarkVerified = jest.fn();
jest.mock("@/app/(auth)/auth/mfa/actions", () => ({
  markMfaVerifiedAction: () => mockMarkVerified(),
}));

const TOTP = { id: "factor-1", status: "verified", factor_type: "totp" };

async function enterCode() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/6-digit code/i), "123456");
  await user.click(screen.getByRole("button", { name: /verify/i }));
  return user;
}

describe("MfaVerifyForm — network resilience", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListFactors.mockResolvedValue({ data: { totp: [TOTP] } });
    mockMarkVerified.mockResolvedValue(undefined);
  });

  it("recovers from a thrown challenge() call instead of spinning forever", async () => {
    mockChallenge.mockRejectedValue(new Error("network down"));

    render(<MfaVerifyForm next="/app" />);
    await enterCode();

    await waitFor(() =>
      expect(screen.getByText(/couldn't reach the server/i)).toBeInTheDocument(),
    );
    expect(screen.getByLabelText(/6-digit code/i)).toBeEnabled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("shows 'incorrect code' on a returned verify error", async () => {
    mockChallenge.mockResolvedValue({ data: { id: "ch-1" }, error: null });
    mockVerify.mockResolvedValue({ error: { message: "invalid" } });

    render(<MfaVerifyForm next="/app" />);
    await enterCode();

    await waitFor(() =>
      expect(screen.getByText(/incorrect code/i)).toBeInTheDocument(),
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("stamps step-up and navigates on success", async () => {
    mockChallenge.mockResolvedValue({ data: { id: "ch-1" }, error: null });
    mockVerify.mockResolvedValue({ error: null });

    render(<MfaVerifyForm next="/app/dashboard" />);
    await enterCode();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/app/dashboard"));
    expect(mockMarkVerified).toHaveBeenCalled();
  });
});
