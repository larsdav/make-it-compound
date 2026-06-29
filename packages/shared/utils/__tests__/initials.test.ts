import { ownerInitials } from "../initials";

describe("ownerInitials", () => {
  it("takes first + last initials for a multi-word name", () => {
    expect(ownerInitials("Bob Partner")).toBe("BP");
    expect(ownerInitials("Ada B. Lovelace")).toBe("AL"); // first + last word
    expect(ownerInitials("Household member")).toBe("HM");
  });

  it("takes the first two letters of a single-word name", () => {
    expect(ownerInitials("Bob")).toBe("BO");
    expect(ownerInitials("Jo")).toBe("JO");
    expect(ownerInitials("x")).toBe("X");
  });

  it("collapses extra whitespace", () => {
    expect(ownerInitials("  Bob   Partner  ")).toBe("BP");
  });

  it("falls back to '?' for an empty / whitespace-only name", () => {
    expect(ownerInitials("")).toBe("?");
    expect(ownerInitials("   ")).toBe("?");
  });
});
