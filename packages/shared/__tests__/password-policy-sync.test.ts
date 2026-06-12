/**
 * Password-policy sync guard — packages/shared/utils/password.ts is the
 * canonical source and lib/auth/password-policy.ts must be its exact mirror
 * (the two files cannot import each other; same arrangement as brand.ts).
 * Fix the lib mirror to match shared, never the other way around.
 */

import {
  PASSWORD_MIN_LENGTH as sharedMin,
  PASSWORD_MAX_LENGTH as sharedMax,
  PASSWORD_RULES as sharedRules,
  checkPasswordRules as sharedCheck,
  passwordMeetsPolicy as sharedMeets,
} from "../utils/password";
import {
  PASSWORD_MIN_LENGTH as webMin,
  PASSWORD_MAX_LENGTH as webMax,
  PASSWORD_RULES as webRules,
  checkPasswordRules as webCheck,
  passwordMeetsPolicy as webMeets,
} from "../../../lib/auth/password-policy";

const SAMPLES = [
  "",
  "short1!A",
  "alllowercase1!",          // no uppercase
  "ALLUPPERCASE1!",          // no lowercase
  "NoDigitsHere!",           // no digit
  "NoSymbolsHere1",          // no symbol
  "Exactly10!Aa".slice(0, 10), // boundary: 10 chars fails
  "ElevenChar1!",            // 12 chars, all classes — passes
  "Valid-Password-2026",
  "a".repeat(300),           // over max
  "Aa1!".repeat(64),         // 256 chars exactly, all classes — passes
  "Aa1!".repeat(64) + "x",   // 257 chars — over max
];

describe("Password policy sync (packages/shared ↔ lib/auth/password-policy)", () => {
  it("length bounds are identical", () => {
    expect(webMin).toBe(sharedMin);
    expect(webMax).toBe(sharedMax);
  });

  it("rule list (keys + labels + order) is identical", () => {
    expect(webRules).toEqual(sharedRules);
  });

  it("rule checks agree on sample passwords", () => {
    for (const p of SAMPLES) {
      expect(webCheck(p)).toEqual(sharedCheck(p));
      expect(webMeets(p)).toBe(sharedMeets(p));
    }
  });

  it("policy is >10 chars with all four character classes", () => {
    expect(sharedMeets("Abcdefghi1!")).toBe(true);   // 11 chars, all classes
    expect(sharedMeets("Abcdefgh1!")).toBe(false);   // 10 chars — too short
    expect(sharedMeets("abcdefghij1!")).toBe(false); // no uppercase
    expect(sharedMeets("ABCDEFGHIJ1!")).toBe(false); // no lowercase
    expect(sharedMeets("Abcdefghijk!")).toBe(false); // no digit
    expect(sharedMeets("Abcdefghijk1")).toBe(false); // no symbol
  });
});
