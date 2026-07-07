/**
 * lib/attribution.ts — pure-helper coverage (growth plan WS-1).
 *
 * The `mic_attrib` cookie is client-writable, so parseAttributionCookie is a
 * trust boundary: spoofed/oversized/garbage payloads must come out null or
 * sanitized+capped, never reach D1 or analytics verbatim.
 */
import {
  buildFirstTouch,
  parseAttributionCookie,
  serializeAttribution,
  isHdyhauValue,
} from "@/lib/attribution";

const NOW = new Date("2026-07-07T12:00:00.000Z");
const base = { referrer: "", path: "/", ownHost: "makeitcompound.com", now: NOW };

describe("buildFirstTouch", () => {
  it("captures utm params (lowercased, sanitized)", () => {
    const ft = buildFirstTouch({
      ...base,
      search: "?utm_source=Newsletter&utm_medium=Email&utm_campaign=July-Launch",
    });
    expect(ft).toEqual({
      source: "newsletter",
      medium: "email",
      campaign: "july-launch",
      referrerHost: null,
      landingPath: "/",
      firstTouchAt: NOW.toISOString(),
    });
  });

  it("infers source/medium from ad click ids when no utm_source", () => {
    expect(buildFirstTouch({ ...base, search: "?gclid=abc123" })).toMatchObject({
      source: "google",
      medium: "cpc",
    });
    expect(buildFirstTouch({ ...base, search: "?fbclid=xyz" })).toMatchObject({
      source: "facebook",
      medium: "social",
    });
  });

  it("keeps an explicit utm_medium over the click-id inference", () => {
    expect(
      buildFirstTouch({ ...base, search: "?gclid=abc&utm_medium=display" }),
    ).toMatchObject({ source: "google", medium: "display" });
  });

  it("captures an external referrer host — host only, never the full URL", () => {
    const ft = buildFirstTouch({
      ...base,
      search: "",
      referrer: "https://www.reddit.com/r/personalfinance/comments/abc?share=1",
    });
    expect(ft?.referrerHost).toBe("www.reddit.com");
    expect(ft?.source).toBeNull();
  });

  it("ignores same-host referrers (internal navigation is not a touch)", () => {
    expect(
      buildFirstTouch({ ...base, search: "", referrer: "https://makeitcompound.com/pricing" }),
    ).toBeNull();
  });

  it("returns null on a signal-less direct visit (first NON-direct touch model)", () => {
    expect(buildFirstTouch({ ...base, search: "" })).toBeNull();
  });

  it("sanitizes hostile input and caps length", () => {
    const ft = buildFirstTouch({
      ...base,
      search: `?utm_source=${encodeURIComponent("<script>evil</script>")}&utm_campaign=${"a".repeat(500)}`,
    });
    expect(ft?.source).toBe("scriptevil/script");
    expect(ft?.campaign).toHaveLength(100);
  });
});

describe("cookie round-trip", () => {
  it("serializes and parses back the same first touch", () => {
    const ft = buildFirstTouch({
      ...base,
      search: "?utm_source=blog&utm_medium=organic",
      referrer: "https://news.ycombinator.com/item?id=1",
      path: "/compare/ynab",
    });
    expect(ft).not.toBeNull();
    expect(parseAttributionCookie(serializeAttribution(ft!))).toEqual(ft);
  });

  it("parses URI-encoded cookie values (how document.cookie stores it)", () => {
    const ft = buildFirstTouch({ ...base, search: "?utm_source=blog" });
    expect(parseAttributionCookie(encodeURIComponent(serializeAttribution(ft!)))).toEqual(ft);
  });

  it("rejects garbage, empty, and signal-less payloads", () => {
    expect(parseAttributionCookie(undefined)).toBeNull();
    expect(parseAttributionCookie("")).toBeNull();
    expect(parseAttributionCookie("not-json")).toBeNull();
    // Landing path alone is no attribution signal.
    expect(parseAttributionCookie(JSON.stringify({ l: "/pricing" }))).toBeNull();
    // Wrong types are dropped, leaving no signal.
    expect(parseAttributionCookie(JSON.stringify({ s: 42 }))).toBeNull();
  });

  it("re-sanitizes a spoofed cookie (client-writable = untrusted)", () => {
    const parsed = parseAttributionCookie(
      JSON.stringify({ s: "EVIL<img src=x>", r: "Attacker.Example", t: "not-a-date" }),
    );
    expect(parsed?.source).toBe("evilimgsrcx");
    expect(parsed?.referrerHost).toBe("attacker.example");
    expect(parsed?.firstTouchAt).toBeNull();
  });
});

describe("isHdyhauValue", () => {
  it("accepts allowlisted values and rejects everything else", () => {
    expect(isHdyhauValue("search")).toBe(true);
    expect(isHdyhauValue("coach_advisor")).toBe(true);
    expect(isHdyhauValue("DROP TABLE")).toBe(false);
    expect(isHdyhauValue("")).toBe(false);
  });
});
