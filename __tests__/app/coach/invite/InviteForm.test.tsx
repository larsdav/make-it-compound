/**
 * Coach InviteForm resilience.
 *
 * REGRESSION: the form awaited the `sendCoachInvite` server action and branched
 * only on the returned `{ ok }`. When the action THREW (dropped connection /
 * aborted RPC) the status stayed "sending" and the button was disabled on a
 * spinner forever. These tests pin: a thrown action surfaces an error and
 * re-enables the button; a returned error is shown; success swaps to the sent
 * state.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import InviteForm from "@/app/(coach)/coach/invite/InviteForm";

const mockSend = jest.fn();
jest.mock("@/app/(coach)/coach/invite/actions", () => ({
  sendCoachInvite: (...args: unknown[]) => mockSend(...args),
  sendBulkCoachInvites: jest.fn(),
}));

const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh, push: jest.fn() }),
}));

describe("InviteForm (coach) — network resilience", () => {
  beforeEach(() => jest.clearAllMocks());

  async function fillAndSubmit() {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/client email/i), "client@example.com");
    await user.click(screen.getByRole("button", { name: /send invitation/i }));
    return user;
  }

  it("recovers from a thrown action instead of spinning forever", async () => {
    mockSend.mockRejectedValue(new Error("Failed to fetch"));

    render(<InviteForm />);
    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/couldn't reach the server/i),
    );
    // Button is interactive again, not stuck on "Sending…".
    expect(screen.getByRole("button", { name: /send invitation/i })).toBeEnabled();
  });

  it("shows a returned { error } without throwing", async () => {
    mockSend.mockResolvedValue({ ok: false, error: "That client already has an invite." });

    render(<InviteForm />);
    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/already has an invite/i),
    );
    expect(screen.getByRole("button", { name: /send invitation/i })).toBeEnabled();
  });

  it("shows the sent confirmation + refreshes on success", async () => {
    mockSend.mockResolvedValue({ ok: true });

    render(<InviteForm />);
    await fillAndSubmit();

    await waitFor(() => expect(screen.getByText(/invitation sent/i)).toBeInTheDocument());
    expect(mockRefresh).toHaveBeenCalled();
  });
});
