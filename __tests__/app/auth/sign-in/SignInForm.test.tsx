/**
 * SignInForm resilience — the magic-link request must never strand the user
 * on a spinning, disabled button.
 *
 * REGRESSION: the form `await`ed the `requestMagicLink` server action and
 * branched only on the returned `{ error }`. When the action THREW instead
 * (dropped connection / aborted RPC mid-submit) the catch never ran, the
 * status stayed "loading", and the submit button was disabled forever with
 * no message. These tests pin the recovery: a thrown action surfaces an
 * error and re-enables the form.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SignInForm from "@/app/(auth)/auth/sign-in/SignInForm";

const mockRequestMagicLink = jest.fn();
jest.mock("@/app/(auth)/auth/sign-in/actions", () => ({
  requestMagicLink: (input: unknown) => mockRequestMagicLink(input),
  // verifyOtpCode is imported by the actions module but unused by the form.
  verifyOtpCode: jest.fn(),
}));

// The real @marsidev/react-turnstile ships ESM that Jest's transform ignores
// (node_modules), so stub it. The form only renders the widget when a site
// key is set; with no key it seeds the captcha token to "dev" — but mock it
// anyway so the import never reaches the untransformed ESM bundle.
jest.mock("@marsidev/react-turnstile", () => ({
  Turnstile: () => null,
}));

// The form only seeds the captcha token to "dev" (enabling submit without a
// real Turnstile challenge) when NO site key is set. `nextJest` loads
// `.env.local` into process.env for tests, and that file DOES define
// NEXT_PUBLIC_TURNSTILE_SITE_KEY — which would render the (mocked-to-null)
// widget, leave captchaToken null, and keep submit permanently disabled. So
// force the key unset for this suite and restore it afterward, making the
// "no site key → submit enabled" precondition explicit instead of ambient.
const ORIGINAL_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

describe("SignInForm — network resilience", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  });

  afterAll(() => {
    if (ORIGINAL_SITE_KEY === undefined) {
      delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    } else {
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = ORIGINAL_SITE_KEY;
    }
  });

  async function submitEmail() {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/email address/i), "user@example.com");
    await user.click(screen.getByRole("button", { name: /send sign-in link/i }));
    return user;
  }

  it("shows a retry message and re-enables the button when the action THROWS", async () => {
    mockRequestMagicLink.mockRejectedValue(new Error("Failed to fetch"));

    render(<SignInForm />);
    await submitEmail();

    // Error surfaced (not a stuck spinner)…
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/couldn't reach the server/i),
    );
    // …and the button is interactive again, not disabled on a spinner.
    expect(screen.getByRole("button", { name: /send sign-in link/i })).toBeEnabled();
  });

  it("surfaces a returned { error } without throwing", async () => {
    mockRequestMagicLink.mockResolvedValue({ error: "Too many requests." });

    render(<SignInForm />);
    await submitEmail();

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/too many requests/i),
    );
    expect(screen.getByRole("button", { name: /send sign-in link/i })).toBeEnabled();
  });

  it("shows the 'check your inbox' confirmation on success", async () => {
    mockRequestMagicLink.mockResolvedValue({});

    render(<SignInForm />);
    await submitEmail();

    await waitFor(() => expect(screen.getByText(/check your inbox/i)).toBeInTheDocument());
  });
});
