/**
 * bank_disconnect_warning copy branches on the send reason (2026-07-22).
 *
 * The entitlement reaper warns a LAPSED SUBSCRIBER — their banks sync fine
 * and the sub gate blocks /app/accounts, so the legacy "hasn't synced /
 * reconnect now" copy was both wrong and a dead-end CTA. The reaper's
 * message now carries `reason: "entitlement_lapsed"` and renders a
 * resubscribe framing pointing at /app/settings/billing (always-allowed for
 * a gated consumer). The stale-items / dormant-accounts sweeps keep the
 * original reconnect copy; a legacy in-flight message without `reason`
 * renders the original copy unchanged.
 *
 * Source-matching pattern: `queue-consumer.ts` transitively imports jose
 * (ESM-only) and can't be loaded in jest — see
 * queue-consumer-render-ai-deferral.test.ts for the same constraint.
 */

import { readFileSync } from "fs";
import { join } from "path";

const s = readFileSync(join(process.cwd(), "src/workers/queue-consumer.ts"), "utf8");

it("EmailQueueMessage's bank_disconnect_warning carries an optional reason union", () => {
  expect(s).toContain(
    '| { type: "bank_disconnect_warning"; userId: string; email: string; daysUntilDisconnect: number; reason?: "entitlement_lapsed" | "inactive" | "dormant_reauth" }',
  );
});

describe("renderEmail's bank_disconnect_warning case", () => {
  const caseMatch = s.match(/case "bank_disconnect_warning":([\s\S]*?)case "bank_disconnected_inactive":/);
  const body = caseMatch?.[1] ?? "";

  // Split on the legacy copy string itself (comments above the branch also
  // mention "hasn't synced", so key on the full user-facing sentence).
  const splitAt = body.indexOf("hasn't synced in a while");

  it("renders the lapsed-subscription branch for reason entitlement_lapsed", () => {
    expect(body).toMatch(/msg\.reason === "entitlement_lapsed"/);
    expect(splitAt).toBeGreaterThan(-1);
    const lapsed = body.slice(body.indexOf('msg.reason === "entitlement_lapsed"'), splitAt);
    expect(lapsed).toContain("Your bank connections will be removed in");
    expect(lapsed).toContain("subscription has ended");
    expect(lapsed).toContain("/app/settings/billing"); // never the gated /app/accounts
    expect(lapsed).toContain(">Resubscribe</a>");
    expect(lapsed).not.toContain("Reconnect");
  });

  it("keeps the legacy reconnect copy as the default (stale/dormant + in-flight legacy messages)", () => {
    const fallback = body.slice(splitAt);
    expect(fallback).toContain("hasn't synced in a while");
    expect(fallback).toContain("/app/accounts");
    expect(fallback).toContain("Reconnect now");
  });
});
