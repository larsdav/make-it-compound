/**
 * Web ↔ mobile copy-mirror guard (2026-07-09), same idea as the brand-sync
 * test: mobile can't import lib/, so mobile/constants/copy.ts hand-mirrors
 * lib/copy.ts. The taglines are brand contracts (customer vs coach audience —
 * see specs/00-architecture.md §Product model) and must never drift between
 * the two clients. Source-level because the mobile file lives outside the
 * root tsconfig paths.
 */
import { readFileSync } from "fs";
import { join } from "path";

function taglineFields(rel: string): Record<string, string> {
  const src = readFileSync(join(process.cwd(), rel), "utf8");
  const out: Record<string, string> = {};
  for (const key of ["tagline", "taglineShort", "taglineCoach", "appName", "brandName"]) {
    const value = src.match(new RegExp(`\\b${key}:\\s*"([^"]*)"`))?.[1];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

describe("lib/copy.ts ↔ mobile/constants/copy.ts stay in sync", () => {
  const web = taglineFields("lib/copy.ts");
  const mobile = taglineFields("mobile/constants/copy.ts");

  it("both files define every shared copy field", () => {
    for (const key of ["tagline", "taglineShort", "taglineCoach", "appName", "brandName"]) {
      expect(web[key]).toBeDefined();
      expect(mobile[key]).toBeDefined();
    }
  });

  it("shared fields are identical on both platforms", () => {
    expect(mobile).toEqual(web);
  });

  it("pins the two audience taglines", () => {
    expect(web.tagline).toBe("Every dollar, building on the last.");
    expect(web.taglineCoach).toBe("Coach the habit. Compound the results.");
  });
});
