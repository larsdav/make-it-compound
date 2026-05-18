/**
 * Tests for the useRealtimeRefresh hook.
 *
 * What we cover:
 *   1. Subscribes to each table passed in (one channel per table).
 *   2. Calls router.refresh() (debounced) when a postgres_changes event fires.
 *   3. Bursts of events within the debounce window collapse to one refresh.
 *   4. Cleanup unsubscribes every channel and cancels any pending refresh.
 *   5. `enabled: false` short-circuits — no subscriptions, no refreshes.
 *
 * We mock the Supabase client to capture channel(...).on(...).subscribe()
 * calls and to expose the handler so we can fire synthetic events.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { renderHook, act } from "@testing-library/react";
import { useRealtimeRefresh } from "@/lib/hooks/useRealtimeRefresh";

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockRefresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

interface CapturedChannel {
  name:       string;
  handler:    ((payload: unknown) => void) | null;
  unsubscribed: boolean;
}

let captured: CapturedChannel[] = [];

const mockRemoveChannel = jest.fn();

jest.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    channel: (name: string) => {
      const c: CapturedChannel = { name, handler: null, unsubscribed: false };
      captured.push(c);
      const builder: any = {};
      builder.on = (_event: string, _filter: unknown, handler: (payload: unknown) => void) => {
        c.handler = handler;
        return builder;
      };
      builder.subscribe = jest.fn(() => builder);
      return builder;
    },
    removeChannel: (channel: any) => {
      // Find the matching channel by reference identity is tricky; identify
      // by mark in our captured list.
      const c = captured.find((x) => !x.unsubscribed);
      if (c) c.unsubscribed = true;
      mockRemoveChannel(channel);
    },
  }),
}));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  captured = [];
});

afterEach(() => {
  jest.useRealTimers();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe("useRealtimeRefresh", () => {
  it("creates one channel per table with unique mount-scoped names", () => {
    renderHook(() => useRealtimeRefresh({ tables: ["transactions", "accounts"], debounceMs: 100 }));
    // Channel names are prefixed `mic:<table>:<mountId>` so a StrictMode
    // double-mount can't reuse the same Supabase channel instance.
    expect(captured.map((c) => c.name)).toEqual([
      expect.stringMatching(/^mic:transactions:[a-z0-9]+$/),
      expect.stringMatching(/^mic:accounts:[a-z0-9]+$/),
    ]);
    // Both channels in one mount share the suffix.
    const idA = captured[0]!.name.split(":")[2];
    const idB = captured[1]!.name.split(":")[2];
    expect(idA).toBe(idB);
  });

  it("calls router.refresh after the debounce window when an event fires", () => {
    renderHook(() => useRealtimeRefresh({ tables: ["transactions"], debounceMs: 200 }));

    act(() => { captured[0]?.handler?.({ event: "INSERT" }); });
    expect(mockRefresh).not.toHaveBeenCalled();

    act(() => { jest.advanceTimersByTime(200); });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("collapses a burst of events into a single refresh", () => {
    renderHook(() => useRealtimeRefresh({ tables: ["transactions"], debounceMs: 500 }));

    act(() => {
      const c = captured[0]?.handler;
      // 50 events landing back-to-back during a Plaid sync.
      for (let i = 0; i < 50; i++) c?.({ event: "INSERT" });
    });

    act(() => { jest.advanceTimersByTime(500); });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("debounces across multiple tables — events on any table reset the timer", () => {
    renderHook(() => useRealtimeRefresh({ tables: ["transactions", "accounts"], debounceMs: 200 }));

    act(() => { captured[0]?.handler?.({ event: "INSERT" }); });
    act(() => { jest.advanceTimersByTime(150); });
    expect(mockRefresh).not.toHaveBeenCalled();

    act(() => { captured[1]?.handler?.({ event: "UPDATE" }); });
    act(() => { jest.advanceTimersByTime(150); });
    expect(mockRefresh).not.toHaveBeenCalled();   // still inside the new 200ms window

    act(() => { jest.advanceTimersByTime(60); });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes all channels on unmount", () => {
    const { unmount } = renderHook(() =>
      useRealtimeRefresh({ tables: ["transactions", "accounts"], debounceMs: 100 }),
    );
    expect(captured.every((c) => !c.unsubscribed)).toBe(true);

    unmount();
    expect(mockRemoveChannel).toHaveBeenCalledTimes(2);
  });

  it("cancels a pending refresh when unmounted before debounce fires", () => {
    const { unmount } = renderHook(() =>
      useRealtimeRefresh({ tables: ["transactions"], debounceMs: 200 }),
    );

    act(() => { captured[0]?.handler?.({ event: "INSERT" }); });
    unmount();
    act(() => { jest.advanceTimersByTime(500); });

    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("does nothing when enabled=false", () => {
    renderHook(() => useRealtimeRefresh({ tables: ["transactions"], enabled: false }));
    expect(captured).toHaveLength(0);
  });

  it("does nothing when tables is empty", () => {
    renderHook(() => useRealtimeRefresh({ tables: [] }));
    expect(captured).toHaveLength(0);
  });
});
