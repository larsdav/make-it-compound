/**
 * Unit tests for the home-value provider abstraction + the RentCast impl.
 * Mocks global.fetch (RentCast REST). Verifies:
 *   • getHomeValueProvider() resolves RentCast by default and throws on unknown
 *   • isHomeValueEnabled() reflects HOME_VALUE_ENABLED
 *   • dollars → integer cents mapping (value + range), confidence null, asOf set
 *   • HTTP/transport failures map to the right HomeValueError category
 *   • 200-with-no-price and missing API key are handled
 */

import {
  getHomeValueProvider,
  isHomeValueEnabled,
  __resetHomeValueProviderForTests,
  HomeValueError,
  formatHomeValueAddress,
} from "@/lib/home-value";
import { RentCastHomeValueProvider } from "@/lib/home-value/providers/rentcast";

const ADDR = { line1: "123 Main St", city: "Austin", state: "TX", postalCode: "78701" };

function jsonRes(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) } as unknown as Response;
}
function errRes(status: number, text = "err") {
  return { ok: false, status, json: async () => ({}), text: async () => text } as unknown as Response;
}

beforeEach(() => {
  __resetHomeValueProviderForTests();
  process.env.RENTCAST_API_KEY = "rc_test_key";
  delete process.env.HOME_VALUE_PROVIDER;
  delete process.env.HOME_VALUE_ENABLED;
});

describe("formatHomeValueAddress", () => {
  it("joins present components and drops blanks", () => {
    expect(formatHomeValueAddress(ADDR)).toBe("123 Main St, Austin, TX, 78701");
    expect(formatHomeValueAddress({ line1: "1 A St", city: null, state: "", postalCode: undefined })).toBe("1 A St");
  });
});

describe("getHomeValueProvider", () => {
  it("resolves RentCast by default and memoizes", () => {
    const a = getHomeValueProvider();
    expect(a.id).toBe("rentcast");
    expect(getHomeValueProvider()).toBe(a);
  });
  it("throws on an unknown provider id", () => {
    __resetHomeValueProviderForTests();
    process.env.HOME_VALUE_PROVIDER = "zillow";
    expect(() => getHomeValueProvider()).toThrow(/Unsupported HOME_VALUE_PROVIDER/);
  });
});

describe("isHomeValueEnabled", () => {
  it("is off by default and on for truthy values", () => {
    expect(isHomeValueEnabled()).toBe(false);
    for (const v of ["true", "1", "yes", "YES"]) {
      process.env.HOME_VALUE_ENABLED = v;
      expect(isHomeValueEnabled()).toBe(true);
    }
    process.env.HOME_VALUE_ENABLED = "false";
    expect(isHomeValueEnabled()).toBe(false);
  });
});

describe("RentCastHomeValueProvider.estimateByAddress", () => {
  const provider = new RentCastHomeValueProvider();

  it("maps dollars to integer cents with range", async () => {
    global.fetch = jest.fn(async () =>
      jsonRes({ price: 221000, priceRangeLow: 208000, priceRangeHigh: 234000, id: "prop_1" }),
    ) as unknown as typeof fetch;

    const est = await provider.estimateByAddress(ADDR);
    expect(est.valueCents).toBe(22_100_000);
    expect(est.rangeLowCents).toBe(20_800_000);
    expect(est.rangeHighCents).toBe(23_400_000);
    expect(est.confidence).toBeNull();
    expect(est.providerRef).toBe("prop_1");
    expect(typeof est.asOf).toBe("string");
    expect(Number.isNaN(Date.parse(est.asOf))).toBe(false);
  });

  it("rounds fractional dollars and tolerates missing range/id", async () => {
    global.fetch = jest.fn(async () => jsonRes({ price: 350000.7 })) as unknown as typeof fetch;
    const est = await provider.estimateByAddress(ADDR);
    expect(est.valueCents).toBe(35_000_070);
    expect(est.rangeLowCents).toBeNull();
    expect(est.rangeHighCents).toBeNull();
    expect(est.providerRef).toBeNull();
  });

  it("throws auth when the API key is missing (no fetch)", async () => {
    delete process.env.RENTCAST_API_KEY;
    const f = jest.fn();
    global.fetch = f as unknown as typeof fetch;
    await expect(provider.estimateByAddress(ADDR)).rejects.toMatchObject({ category: "auth" });
    expect(f).not.toHaveBeenCalled();
  });

  it("throws invalid_request for an empty address", async () => {
    await expect(provider.estimateByAddress({ line1: "" })).rejects.toMatchObject({ category: "invalid_request" });
  });

  it("maps a 200 with no usable price to not_found", async () => {
    global.fetch = jest.fn(async () => jsonRes({ price: 0 })) as unknown as typeof fetch;
    await expect(provider.estimateByAddress(ADDR)).rejects.toMatchObject({ category: "not_found" });
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [404, "not_found"],
    [429, "rate_limited"],
    [400, "invalid_request"],
  ])("maps HTTP %i to %s", async (status, category) => {
    global.fetch = jest.fn(async () => errRes(status)) as unknown as typeof fetch;
    const err = await provider.estimateByAddress(ADDR).catch((e) => e);
    expect(err).toBeInstanceOf(HomeValueError);
    expect(err.category).toBe(category);
  });
});
