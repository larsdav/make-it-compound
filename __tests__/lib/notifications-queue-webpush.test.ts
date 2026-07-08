/**
 * Consumer-side Web Push fan-out for notify() (queue-group fix #38).
 *
 * When notify() runs ON the consumer worker (Plaid-sync budget/anomaly/reauth/
 * recurring alerts, the net-worth-milestone cron), NOTIFICATION_HUB is bound so
 * pushToConsumer takes the direct-DO `if (hub)` branch. That branch used to
 * stop after the DO broadcast (open tabs) and never fan out to Web Push (CLOSED
 * tabs) — unlike the main worker, which reaches Web Push via the CONSUMER
 * binding → handleInternalPush → maybeWebPush. The fix calls maybeConsumerWebPush
 * after the DO broadcast, so the consumer path gets the same closed-tab channel.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv() as unknown as Record<string, unknown>;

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

// Spy on the Web Push fan-out. vapidFromEnv (@/lib/push/web-push) stays REAL so
// the VAPID-gating half of maybeConsumerWebPush is genuinely exercised.
const fanoutWebPush = jest.fn().mockResolvedValue({ sent: 1, gone: 0, failed: 0 });
jest.mock("@/lib/push/fanout", () => ({ fanoutWebPush }));

import { notify } from "@/lib/notifications";

const globalFetch = jest.spyOn(global, "fetch");

// Bind the NotificationHub DO so pushToConsumer takes the consumer `if (hub)`
// branch, and strip the HTTP transports to prove they are not used.
const hubFetch = jest.fn().mockResolvedValue(new Response(null, { status: 200 }));
env.NOTIFICATION_HUB = {
  idFromName: jest.fn().mockReturnValue("do-id-u1"),
  get:        jest.fn().mockReturnValue({ fetch: hubFetch }),
};
delete env.CONSUMER;
delete env.CONSUMER_WORKER_URL;

beforeEach(() => {
  jest.clearAllMocks();
  pending.length = 0;
  const stmt = (env.DB_NOTIFS as { _stmt: { prepare: jest.Mock; bind: jest.Mock; first: jest.Mock; run: jest.Mock } })._stmt;
  (env.DB_NOTIFS as { prepare: jest.Mock }).prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.first.mockResolvedValue(null);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  hubFetch.mockResolvedValue(new Response(null, { status: 200 }));
  fanoutWebPush.mockResolvedValue({ sent: 1, gone: 0, failed: 0 });
});

it("fans out to Web Push after the DO broadcast when VAPID is configured", async () => {
  env.VAPID_PUBLIC_KEY  = "test-public";
  env.VAPID_PRIVATE_KEY = "test-private";
  env.VAPID_SUBJECT     = "mailto:ops@makeitcompound.com";
  env.ENVIRONMENT       = "production";
  try {
    await notify({
      userId: "u1",
      type: "budget_threshold_over",
      title: "Groceries is over budget",
      body: "You've spent 105% of Groceries.",
      actionUrl: "/app/budget",
    });
    await Promise.all(pending);

    // DO broadcast (open tabs) still happens.
    expect(hubFetch).toHaveBeenCalledTimes(1);

    // Web Push (closed tabs) now also fires — the missing channel this fixes.
    expect(fanoutWebPush).toHaveBeenCalledTimes(1);
    const [db, vapid, userId, payload, environment] = fanoutWebPush.mock.calls[0];
    expect(db).toBe(env.DB_NOTIFS);
    expect(vapid).toEqual({
      publicKey:  "test-public",
      privateKey: "test-private",
      subject:    "mailto:ops@makeitcompound.com",
    });
    expect(userId).toBe("u1");
    expect(payload).toMatchObject({
      title: "Groceries is over budget",
      url:   "/app/budget",
    });
    // The ENVIRONMENT suppression signal is threaded through so the deployed
    // dev worker never pushes to real browsers.
    expect(environment).toBe("production");

    // No HTTP hop — the consumer calls the DO + push in-process.
    expect(globalFetch).not.toHaveBeenCalled();
  } finally {
    delete env.VAPID_PUBLIC_KEY;
    delete env.VAPID_PRIVATE_KEY;
    delete env.VAPID_SUBJECT;
    delete env.ENVIRONMENT;
  }
});

it("no-ops Web Push (still broadcasts to the DO) when VAPID is unconfigured", async () => {
  // No VAPID keys → vapidFromEnv returns null → fanoutWebPush is never called,
  // but the live DO broadcast to open tabs must still happen.
  await notify({ userId: "u1", type: "system", title: "T" });
  await Promise.all(pending);

  expect(hubFetch).toHaveBeenCalledTimes(1);
  expect(fanoutWebPush).not.toHaveBeenCalled();
});

it("does not throw out of notify() when Web Push fan-out rejects", async () => {
  env.VAPID_PUBLIC_KEY  = "test-public";
  env.VAPID_PRIVATE_KEY = "test-private";
  fanoutWebPush.mockRejectedValueOnce(new Error("push service down"));
  const spy = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const id = await notify({ userId: "u1", type: "system", title: "T" });
    await Promise.all(pending);
    // notify() resolves normally — the push write is best-effort.
    expect(id).not.toBeNull();
    expect(hubFetch).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
    delete env.VAPID_PUBLIC_KEY;
    delete env.VAPID_PRIVATE_KEY;
  }
});
