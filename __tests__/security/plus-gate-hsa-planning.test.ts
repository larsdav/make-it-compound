/**
 * Plus-gate tripwire for the HSA vault + FIRE plan API surface.
 *
 * Every route under app/api/hsa/ and app/api/planning/ is a Compound Plus
 * feature END TO END (no free capture leg — the tax-export precedent, see
 * specs/financial-planning.md). This source-scan asserts each route file
 * actually wires the gate (`isPlusTier` + `PLUS_REQUIRED_CODE`), so a new
 * sibling route added without the check fails the suite instead of shipping
 * an ungated Plus surface. Same spirit as the frozen allowlist in
 * api-mfa-gate.test.ts.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");
const GATED_DIRS = [
  join(REPO_ROOT, "app", "api", "hsa"),
  join(REPO_ROOT, "app", "api", "planning"),
];

function routeFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...routeFilesUnder(p));
    else if (entry === "route.ts") out.push(p);
  }
  return out;
}

describe("HSA + planning routes are Plus-gated", () => {
  const files = GATED_DIRS.flatMap(routeFilesUnder);

  it("found the expected route files (guard against a silent rename)", () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  for (const file of GATED_DIRS.flatMap(routeFilesUnder)) {
    const rel = file.slice(REPO_ROOT.length + 1);
    it(`${rel} checks isPlusTier and returns PLUS_REQUIRED_CODE`, () => {
      const src = readFileSync(file, "utf8");
      expect(src).toContain("isPlusTier");
      expect(src).toContain("PLUS_REQUIRED_CODE");
    });
  }
});
