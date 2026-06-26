import { US_STATES, US_STATE_CODES } from "@/lib/us-states";
import { parseStoredAddress } from "@/app/(app)/app/accounts/account-form-config";

/**
 * The State dropdown stores 2-letter codes that must round-trip with the stored
 * single-line address. These guard the data shape and the parser↔dropdown
 * contract (a mismatch would silently blank the State field on edit).
 */
describe("US_STATES", () => {
  it("covers the 50 states + DC, each a unique 2-letter uppercase code", () => {
    expect(US_STATES).toHaveLength(51);
    const codes = US_STATES.map((s) => s.code);
    expect(new Set(codes).size).toBe(51);
    for (const s of US_STATES) {
      expect(s.code).toMatch(/^[A-Z]{2}$/);
      expect(s.name.length).toBeGreaterThan(0);
    }
    expect(US_STATE_CODES.has("TX")).toBe(true);
    expect(US_STATE_CODES.has("DC")).toBe(true);
    expect(US_STATE_CODES.has("ZZ")).toBe(false);
  });

  it("parseStoredAddress yields a code the dropdown can select", () => {
    // The parser uppercases a 2-letter state; it must land in the option set so
    // an edited address re-selects its state instead of falling back to blank.
    const parsed = parseStoredAddress("123 Main St, Austin, tx 78701");
    expect(parsed.state).toBe("TX");
    expect(US_STATE_CODES.has(parsed.state)).toBe(true);
  });
});
