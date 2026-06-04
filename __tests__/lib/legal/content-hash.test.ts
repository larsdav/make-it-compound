import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LEGAL_DOCUMENTS } from "@/lib/legal/content";

/**
 * Pins each legal document's declared content hash to the actual source file
 * that renders it. If you edit a legal page (a content change), this test
 * fails until you recompute the hash in lib/legal/content.ts — at which point
 * you must also consciously decide whether to bump the version in
 * lib/legal/versions.ts. This is the forcing function that keeps the hash we
 * store against each user's acceptance an honest fingerprint of what they saw.
 */

const REPO_ROOT = process.cwd();

function normalisedSha256(filePath: string): string {
  // Normalise CRLF→LF so the hash is identical on Windows dev + Linux CI
  // regardless of git autocrlf. Must match how content.ts authors compute it.
  const text = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

describe("legal content hashes", () => {
  it.each(LEGAL_DOCUMENTS.map((d) => [d.key, d] as const))(
    "%s hash matches its rendering source file",
    (_key, doc) => {
      const filePath = path.resolve(REPO_ROOT, doc.sourceFile);
      expect(fs.existsSync(filePath)).toBe(true);
      expect(normalisedSha256(filePath)).toBe(doc.hash);
    },
  );

  it("declares a non-empty version + 64-hex hash for every document", () => {
    for (const doc of LEGAL_DOCUMENTS) {
      expect(doc.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(doc.hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
