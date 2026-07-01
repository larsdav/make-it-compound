/**
 * Provider detection for a coach's booking URL (bring-your-own-scheduler).
 * Pure logic — no I/O, no mocks. Guards the anti-spoof-relevant contract
 * (which origin/event a KNOWN provider trusts) and the "unknown → link
 * fallback" safety net.
 */

import { detectScheduler, schedulerContract } from "@/lib/coach/scheduler";

describe("detectScheduler", () => {
  it("classifies Calendly hosts (incl. subdomains + www)", () => {
    expect(detectScheduler("https://calendly.com/jane")).toBe("calendly");
    expect(detectScheduler("https://www.calendly.com/jane/intro")).toBe("calendly");
    expect(detectScheduler("https://acme.calendly.com/team")).toBe("calendly");
  });

  it("classifies Cal.com hosts (incl. app + user subdomains)", () => {
    expect(detectScheduler("https://cal.com/jane")).toBe("calcom");
    expect(detectScheduler("https://app.cal.com/jane/30min")).toBe("calcom");
    expect(detectScheduler("https://jane.cal.com/intro")).toBe("calcom");
  });

  it("returns 'other' for unknown schedulers → outbound link fallback", () => {
    expect(detectScheduler("https://acuityscheduling.com/jane")).toBe("other");
    expect(detectScheduler("https://savvycal.com/jane")).toBe("other");
  });

  it("rejects look-alike hosts (suffix-anchored, not substring)", () => {
    expect(detectScheduler("https://calendly.com.evil.example/x")).toBe("other");
    expect(detectScheduler("https://notcalendly.com/x")).toBe("other");
    expect(detectScheduler("https://evil-cal.com.attacker.net/x")).toBe("other");
  });

  it("returns 'other' for empty, non-https, or unparseable URLs", () => {
    expect(detectScheduler("")).toBe("other");
    expect(detectScheduler(null)).toBe("other");
    expect(detectScheduler(undefined)).toBe("other");
    expect(detectScheduler("http://calendly.com/jane")).toBe("other"); // non-https
    expect(detectScheduler("not a url")).toBe("other");
    expect(detectScheduler("javascript:alert(1)")).toBe("other");
  });
});

describe("schedulerContract", () => {
  it("binds Calendly to its origin + success event", () => {
    const c = schedulerContract("https://calendly.com/jane");
    expect(c.provider).toBe("calendly");
    expect(c.messageOrigin).toBe("https://calendly.com");
    expect(c.successEvent).toBe("calendly.event_scheduled");
  });

  it("binds Cal.com to its origin + success event", () => {
    const c = schedulerContract("https://app.cal.com/jane/30min");
    expect(c.provider).toBe("calcom");
    expect(c.messageOrigin).toBe("https://app.cal.com");
    expect(c.successEvent).toBe("bookingSuccessful");
  });

  it("gives 'other' a null origin + event (listener never attaches)", () => {
    const c = schedulerContract("https://acuityscheduling.com/jane");
    expect(c.provider).toBe("other");
    expect(c.messageOrigin).toBeNull();
    expect(c.successEvent).toBeNull();
  });
});
