/**
 * trackedSend on a deployed non-prod worker (ENVIRONMENT set ≠ "production"):
 *
 *   • The Resend send is suppressed entirely — the client is never even
 *     constructed (see suppressOutboundMessaging in lib/prod-guard.ts).
 *   • The suppressed-path log line must NOT leak the recipient address
 *     (NOTIF-5): the field is keyed `recipient` so lib/log's SENSITIVE_KEY
 *     redactor replaces it — the old `to` key sailed straight past the
 *     redactor and dumped the raw email into tail.
 */

jest.mock("resend", () => ({
  Resend: jest.fn(() => ({ emails: { send: jest.fn() } })),
}));

import { Resend } from "resend";
import { trackedSend } from "@/lib/email";

const ORIG_ENVIRONMENT = process.env.ENVIRONMENT;
const ORIG_ALLOW_DEV_OUTBOUND = process.env.ALLOW_DEV_OUTBOUND;

afterEach(() => {
  if (ORIG_ENVIRONMENT === undefined) delete process.env.ENVIRONMENT;
  else process.env.ENVIRONMENT = ORIG_ENVIRONMENT;
  if (ORIG_ALLOW_DEV_OUTBOUND === undefined) delete process.env.ALLOW_DEV_OUTBOUND;
  else process.env.ALLOW_DEV_OUTBOUND = ORIG_ALLOW_DEV_OUTBOUND;
  jest.restoreAllMocks();
});

describe("trackedSend suppression on the deployed dev worker", () => {
  it("suppresses the send and REDACTS the recipient in the log line (NOTIF-5)", async () => {
    process.env.ENVIRONMENT = "development";
    delete process.env.ALLOW_DEV_OUTBOUND;
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});

    await trackedSend({
      to:      "real.person@example.com",
      subject: "Hello",
      html:    "<p>hi</p>",
    });

    // Nothing sent — the Resend client is never constructed on this path.
    expect(Resend).not.toHaveBeenCalled();

    const line = infoSpy.mock.calls
      .map((c) => String(c[0]))
      .find((s) => s.includes("email_suppressed_non_prod"));
    expect(line).toBeDefined();
    // The `recipient` key is in lib/log's SENSITIVE_KEY pattern → redacted.
    expect(line).toContain('"recipient":"[REDACTED]"');
    expect(line).not.toContain("real.person@example.com");
  });
});
