import { sumPretax, type PretaxComponents } from "@/lib/savings/pretax";

describe("sumPretax", () => {
  it("sums all three pre-tax buckets", () => {
    const components: PretaxComponents = {
      four01kCents: 500_00,
      matchCents: 250_00,
      hsaCents: 150_00,
    };
    expect(sumPretax(components)).toBe(900_00);
  });

  it("returns zero when all components are zero", () => {
    expect(sumPretax({ four01kCents: 0, matchCents: 0, hsaCents: 0 })).toBe(0);
  });

  it("works when only 401k is non-zero", () => {
    expect(sumPretax({ four01kCents: 2000_00, matchCents: 0, hsaCents: 0 })).toBe(2000_00);
  });

  it("works when only match is non-zero", () => {
    expect(sumPretax({ four01kCents: 0, matchCents: 500_00, hsaCents: 0 })).toBe(500_00);
  });

  it("works when only HSA is non-zero", () => {
    expect(sumPretax({ four01kCents: 0, matchCents: 0, hsaCents: 366_67 })).toBe(366_67);
  });

  it("handles large real-world values — $23,500 401k + $11,750 match + $4,300 HSA", () => {
    const components: PretaxComponents = {
      four01kCents: 2_350_000,  // $23,500
      matchCents:   1_175_000,  // $11,750
      hsaCents:     430_000,    // $4,300
    };
    expect(sumPretax(components)).toBe(3_955_000);
  });

  it("the three buckets are additive — order does not matter", () => {
    const a = sumPretax({ four01kCents: 100, matchCents: 200, hsaCents: 300 });
    const b = sumPretax({ four01kCents: 300, matchCents: 100, hsaCents: 200 });
    expect(a).toBe(b);
  });
});
