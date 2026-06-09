/**
 * Tests for lib/mutations/coach-messages.ts — the shared send mutation that
 * sits behind BOTH the web Server Actions and the REST mirrors.
 *
 * The data-layer scoping is covered in __tests__/lib/coach/messages.test.ts.
 * Here we assert the SIDE-EFFECT wiring the mutation adds:
 *   - notify() targets the RECIPIENT (the other party), with the right
 *     `coach_message` type + role-correct actionUrl.
 *   - pushInvalidate() targets the recipient with ["coach_messages"].
 *   - A failed underlying send fires NEITHER side effect.
 */

const sendByCoach   = jest.fn();
const sendByClient   = jest.fn();
const markThreadRead = jest.fn();
const notify         = jest.fn();
const pushInvalidate = jest.fn();

jest.mock("@/lib/coach/messages", () => ({
  sendByCoach:   (...a: unknown[]) => sendByCoach(...a),
  sendByClient:   (...a: unknown[]) => sendByClient(...a),
  markThreadRead: (...a: unknown[]) => markThreadRead(...a),
}));
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));
jest.mock("@/lib/realtime", () => ({ pushInvalidate: (...a: unknown[]) => pushInvalidate(...a) }));

import { dbSendCoachMessage } from "@/lib/mutations/coach-messages";

beforeEach(() => {
  jest.clearAllMocks();
  notify.mockResolvedValue("notif-id");
  pushInvalidate.mockResolvedValue(undefined);
});

describe("dbSendCoachMessage — coach sender", () => {
  beforeEach(() => sendByCoach.mockResolvedValue({ ok: true, id: "m1" }));

  it("routes through sendByCoach and returns the id", async () => {
    const res = await dbSendCoachMessage({
      coachId: "c1", clientId: "u1", senderRole: "coach", body: "hi", senderName: "Coach Pat",
    });
    expect(res).toEqual({ ok: true, id: "m1" });
    expect(sendByCoach).toHaveBeenCalledWith({ coachId: "c1", clientId: "u1", body: "hi" });
    expect(sendByClient).not.toHaveBeenCalled();
  });

  it("notifies the CLIENT (recipient) with the client-thread actionUrl", async () => {
    await dbSendCoachMessage({
      coachId: "c1", clientId: "u1", senderRole: "coach", body: "hi", senderName: "Coach Pat",
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      userId:    "u1",
      type:      "coach_message",
      actionUrl: "/app/coach-thread",
      title:     expect.stringContaining("Coach Pat"),
    }));
  });

  it("invalidates coach_messages for the CLIENT", async () => {
    await dbSendCoachMessage({
      coachId: "c1", clientId: "u1", senderRole: "coach", body: "hi",
    });
    expect(pushInvalidate).toHaveBeenCalledWith("u1", ["coach_messages"]);
  });
});

describe("dbSendCoachMessage — client sender", () => {
  beforeEach(() => sendByClient.mockResolvedValue({ ok: true, id: "m2" }));

  it("notifies the COACH (recipient) with the coach client-view actionUrl", async () => {
    await dbSendCoachMessage({
      coachId: "c1", clientId: "u1", senderRole: "client", body: "yo", senderName: "Sam",
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      userId:    "c1",
      type:      "coach_message",
      actionUrl: "/coach/clients/u1",
      title:     expect.stringContaining("Sam"),
    }));
    expect(pushInvalidate).toHaveBeenCalledWith("c1", ["coach_messages"]);
  });
});

describe("dbSendCoachMessage — failed send", () => {
  it("fires no notify / invalidate when the underlying send fails", async () => {
    sendByCoach.mockResolvedValue({ ok: false, error: "insert_failed" });
    const res = await dbSendCoachMessage({
      coachId: "c1", clientId: "u1", senderRole: "coach", body: "hi",
    });
    expect(res).toEqual({ ok: false, error: "insert_failed" });
    expect(notify).not.toHaveBeenCalled();
    expect(pushInvalidate).not.toHaveBeenCalled();
  });
});

describe("dbSendCoachMessage — title fallback", () => {
  it("falls back to a generic sender label when senderName is blank", async () => {
    sendByCoach.mockResolvedValue({ ok: true, id: "m3" });
    await dbSendCoachMessage({
      coachId: "c1", clientId: "u1", senderRole: "coach", body: "hi", senderName: "   ",
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining("Your coach"),
    }));
  });
});
