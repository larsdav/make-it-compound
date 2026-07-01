/**
 * Booking-ingest mutation (bring-your-own-scheduler Tier B).
 *
 * Asserts the sanity-bounding of the advisory start time, that provenance is
 * stamped, that the coach is always notified with an idempotent dedupeId, and
 * that a missing/out-of-bounds time degrades gracefully (no pointer, still ok,
 * still notifies).
 */

const setNextSessionOnly = jest.fn().mockResolvedValue({ ok: true });
const notify = jest.fn().mockResolvedValue("notif-id");

jest.mock("@/lib/coach/cadence", () => ({
  setNextSessionOnly: (...args: unknown[]) => setNextSessionOnly(...args),
}));
jest.mock("@/lib/notifications", () => ({
  notify: (...args: unknown[]) => notify(...args),
}));

import { ingestBooking } from "@/lib/mutations/coach-booking-ingest";

const COACH = "coach-1";
const CLIENT = "client-1";

function future(msFromNow: number): string {
  return new Date(Date.now() + msFromNow).toISOString();
}

beforeEach(() => {
  setNextSessionOnly.mockClear();
  notify.mockClear();
});

describe("ingestBooking", () => {
  it("sets the pointer + notifies for a valid future booking", async () => {
    const startTime = future(3 * 24 * 60 * 60 * 1000); // 3 days out
    const res = await ingestBooking({
      coachId: COACH, clientId: CLIENT, clientName: "Dana R.",
      source: "calendly_embed", startTime,
    });

    expect(res).toEqual({ ok: true, pointerSet: true });
    expect(setNextSessionOnly).toHaveBeenCalledWith(
      expect.objectContaining({
        coachId: COACH, clientId: CLIENT,
        bookingSource: "calendly_embed",
      }),
    );
    expect(notify).toHaveBeenCalledTimes(1);
    const arg = notify.mock.calls[0][0];
    expect(arg.userId).toBe(COACH);           // notify the COACH, not the client
    expect(arg.type).toBe("system");
    expect(arg.actionUrl).toBe(`/coach/clients/${CLIENT}`);
    expect(typeof arg.dedupeId).toBe("string"); // idempotent
    expect(arg.dedupeId).toContain("booking:");
  });

  it("does NOT set a pointer for a missing start time, but still notifies", async () => {
    const res = await ingestBooking({
      coachId: COACH, clientId: CLIENT, source: "calcom_embed",
    });
    expect(res).toEqual({ ok: true, pointerSet: false });
    expect(setNextSessionOnly).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("rejects a past start time (no pointer)", async () => {
    const res = await ingestBooking({
      coachId: COACH, clientId: CLIENT, source: "calendly_embed",
      startTime: future(-60 * 60 * 1000), // 1h ago
    });
    expect(res.ok).toBe(true);
    expect((res as { pointerSet: boolean }).pointerSet).toBe(false);
    expect(setNextSessionOnly).not.toHaveBeenCalled();
  });

  it("rejects a start time more than ~12 months out (no pointer)", async () => {
    const res = await ingestBooking({
      coachId: COACH, clientId: CLIENT, source: "calendly_embed",
      startTime: future(400 * 24 * 60 * 60 * 1000), // ~13 months
    });
    expect((res as { pointerSet: boolean }).pointerSet).toBe(false);
    expect(setNextSessionOnly).not.toHaveBeenCalled();
  });

  it("rejects an unparseable start time (no pointer)", async () => {
    const res = await ingestBooking({
      coachId: COACH, clientId: CLIENT, source: "calendly_embed",
      startTime: "not-a-date",
    });
    expect((res as { pointerSet: boolean }).pointerSet).toBe(false);
    expect(setNextSessionOnly).not.toHaveBeenCalled();
  });

  it("uses a fallback name when clientName is absent", async () => {
    await ingestBooking({
      coachId: COACH, clientId: CLIENT, source: "calendly_embed",
      startTime: future(24 * 60 * 60 * 1000),
    });
    const arg = notify.mock.calls[0][0];
    expect(arg.body).toMatch(/^A client booked a session/);
  });
});
