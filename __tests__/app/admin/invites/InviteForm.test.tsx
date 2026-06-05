/**
 * Admin InviteForm resilience.
 *
 * REGRESSION: the form awaited `fetch("/api/admin/invite")` without a
 * try/catch, so a rejected fetch (offline / dropped connection) left status
 * "loading" and the button disabled on "Creating…" forever. These tests pin:
 * a rejected fetch surfaces an error + re-enables the button; a non-ok
 * response shows the server error; success renders the result.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import InviteForm from "@/app/(admin)/admin/invites/InviteForm";

const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh, push: jest.fn() }),
}));

describe("InviteForm (admin) — network resilience", () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    // @ts-expect-error cleanup the per-test fetch stub
    delete global.fetch;
  });

  async function fillAndSubmit() {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^email/i), "client@example.com");
    await user.click(screen.getByRole("button", { name: /create invite/i }));
    return user;
  }

  it("recovers from a rejected fetch instead of spinning forever", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("Failed to fetch"));

    render(<InviteForm />);
    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/couldn't reach the server/i),
    );
    expect(screen.getByRole("button", { name: /create invite/i })).toBeEnabled();
  });

  it("shows the server error on a non-ok response", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Email already invited." }),
    });

    render(<InviteForm />);
    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/already invited/i),
    );
    expect(screen.getByRole("button", { name: /create invite/i })).toBeEnabled();
  });

  it("renders the invite result + refreshes on success", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ inviteUrl: "https://x/invite/abc", emailSent: true }),
    });

    render(<InviteForm />);
    await fillAndSubmit();

    await waitFor(() =>
      expect(screen.getByText(/invite email sent successfully/i)).toBeInTheDocument(),
    );
    expect(mockRefresh).toHaveBeenCalled();
  });
});
