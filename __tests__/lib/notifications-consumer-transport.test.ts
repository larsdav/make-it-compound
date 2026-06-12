/**
 * Transport selection for the live-WebSocket push (`pushToConsumer` inside
 * lib/notifications.ts), exercised through notify().
 *
 * The contract: prefer the CONSUMER service binding (in-process RPC) and only
 * fall back to a public fetch on CONSUMER_WORKER_URL when the binding is
 * absent. The public `consumer.makeitcompound.com` domain sits behind the
 * Cloudflare edge, which answers programmatic POSTs with 403 *before* they
 * reach the worker (the worker itself returns 404 for a bad secret) — that
 * edge hop was the source of the "push returned 403" Sentry errors, so the
 * binding path must win whenever it exists.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv() as unknown as Record<string, unknown>;
const consumerFetch = jest.fn().mockResolvedValue(new Response(null, { status: 200 }));

// Augment the mock env with the consumer transport bits notify()'s
// pushToConsumer reads: the CONSUMER service binding + the shared secret.
env.CONSUMER = { fetch: consumerFetch };
env.JOBS_TRIGGER_SECRET = "test-secret";
env.CONSUMER_WORKER_URL = "https://consumer.example.com";

// Collect fire-and-forget promises so the test can await them deterministically.
const pending: Promise<unknown>[] = [];
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
  waitUntil:   (p: Promise<unknown>) => { pending.push(p); },
}));

jest.mock("@/lib/notification-prefs", () => ({
  getNotificationPrefs: () => Promise.resolve({}),
  gateForNotificationType: () => null,
}));

// Native FCM path is irrelevant here — stub it to a no-op.
jest.mock("@/lib/notifications/push", () => ({
  androidChannelForType: () => "account",
  dispatchPushIfTokens: () => Promise.resolve({ sent: 0, pruned: 0 }),
}));

import { notify } from "@/lib/notifications";

const globalFetch = jest.spyOn(global, "fetch");

beforeEach(() => {
  jest.clearAllMocks();
  pending.length = 0;
  const stmt = (env.DB_NOTIFS as { _stmt: { prepare: jest.Mock; bind: jest.Mock; first: jest.Mock; run: jest.Mock } })._stmt;
  (env.DB_NOTIFS as { prepare: jest.Mock }).prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  consumerFetch.mockResolvedValue(new Response(null, { status: 200 }));
});

it("pushes over the CONSUMER binding and never hits the public edge", async () => {
  await notify({ userId: "u1", type: "system", title: "T" });
  await Promise.all(pending);

  expect(consumerFetch).toHaveBeenCalledTimes(1);
  const [url, init] = consumerFetch.mock.calls[0];
  expect(String(url)).toMatch(/\/__notify-internal$/);
  expect((init as RequestInit).method).toBe("POST");
  expect((init as { headers: Record<string, string> }).headers["x-jobs-secret"]).toBe("test-secret");

  // The whole point of the fix: the public fetch path is not taken.
  expect(globalFetch).not.toHaveBeenCalled();
});

it("does not throw out of notify() when the binding returns a non-404 error", async () => {
  consumerFetch.mockResolvedValue(new Response(null, { status: 403 }));
  const spy = jest.spyOn(console, "error").mockImplementation(() => {});
  const id = await notify({ userId: "u1", type: "system", title: "T" });
  await Promise.all(pending);
  // notify() swallows the rejection in its fire-and-forget catch.
  expect(id).not.toBeNull();
  spy.mockRestore();
});
