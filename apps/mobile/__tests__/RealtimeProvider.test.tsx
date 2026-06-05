/**
 * RealtimeProvider lifecycle — the socket must NOT enter a reconnect loop
 * while the app is backgrounded, and must re-open exactly once on foreground.
 *
 * Regression: closing the socket on `background` used to trigger the onclose
 * backoff loop (cancelled was still false), which kept waking the radio while
 * suspended and left a stale socket that defeated the foreground re-open guard.
 */

import { act, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { AppState } from "react-native";

// ── Mocks ────────────────────────────────────────────────────────────────────
const mockGetNotificationToken = jest.fn(async () => ({ token: "t", wsUrl: "wss://x/ws" }));
jest.mock("@/api/endpoints", () => ({ getNotificationToken: () => mockGetNotificationToken() }));
jest.mock("@/auth/AuthContext", () => ({ useAuth: () => ({ status: "signed-in" }) }));
jest.mock("@/api/queryClient", () => ({
  qk: {
    accounts: { all: ["accounts"] }, boot: ["boot"], notifications: ["notifications"],
    goals: ["goals"], debts: ["debts"], categories: ["categories"],
  },
}));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn() }) }));

// Fake WebSocket that records instances and lets the test drive lifecycle events.
class FakeWS {
  static instances: FakeWS[] = [];
  static OPEN = 1;
  readyState = FakeWS.OPEN;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = jest.fn(() => { this.readyState = 3; this.onclose?.(); });
  send = jest.fn();
  constructor(public url: string) { FakeWS.instances.push(this); }
}

import { RealtimeProvider } from "@/realtime/RealtimeProvider";

let appStateHandler: ((s: string) => void) | null = null;

beforeEach(() => {
  jest.useFakeTimers();
  FakeWS.instances = [];
  mockGetNotificationToken.mockClear();
  appStateHandler = null;
  // @ts-expect-error — inject the fake socket constructor.
  global.WebSocket = FakeWS;
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_e: string, cb: (s: string) => void) => {
    appStateHandler = cb;
    return { remove: jest.fn() };
  }) as unknown as typeof AppState.addEventListener);
});

afterEach(() => {
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function flush() {
  // Let the async connect() (token mint) resolve.
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

it("does not reconnect while backgrounded, and re-opens once on foreground", async () => {
  render(<RealtimeProvider><Text>x</Text></RealtimeProvider>);
  await flush();
  expect(FakeWS.instances).toHaveLength(1);
  const first = FakeWS.instances[0]!;
  act(() => { first.onopen?.(); });

  // Background → socket closes; its onclose must NOT schedule a reconnect.
  act(() => { appStateHandler?.("background"); });
  expect(first.close).toHaveBeenCalled();
  // Advance well past the max backoff window — no new socket may appear.
  act(() => { jest.advanceTimersByTime(60_000); });
  expect(FakeWS.instances).toHaveLength(1);

  // Foreground → exactly one new socket opens.
  act(() => { appStateHandler?.("active"); });
  await flush();
  expect(FakeWS.instances).toHaveLength(2);
});

it("reconnects with backoff on an unexpected close (foregrounded)", async () => {
  render(<RealtimeProvider><Text>x</Text></RealtimeProvider>);
  await flush();
  const first = FakeWS.instances[0]!;
  act(() => { first.onopen?.(); });

  // Simulate a network drop (not a background close).
  act(() => { first.onclose?.(); });
  // First backoff is 2s.
  act(() => { jest.advanceTimersByTime(2_000); });
  await flush();
  expect(FakeWS.instances).toHaveLength(2);
});
