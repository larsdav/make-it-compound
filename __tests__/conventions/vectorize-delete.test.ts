/**
 * Conventions test: every Vectorize delete goes through
 * `deleteVectorsByIdChunked` (lib/ai/embeddings.ts).
 *
 * Vectorize enforces a HARD cap of 100 ids per `deleteByIds` call:
 *   VECTOR_DELETE_ERROR (code = 40007): too many ids in payload; max id
 *   count is 100
 *
 * The 2026-07-02 prod incident: `lib/plaid/sync.ts` passed 114 removed
 * transaction ids to `deleteTransactionEmbeddings` in one call, which handed
 * them to `VECTORIZE.deleteByIds` unchunked — the delete failed and the
 * vectors leaked. Two other sites (lib/lifecycle/deletion.ts and
 * src/workers/cron/daily.ts) chunked at 500, silently over the cap for any
 * batch of 101–500. The fix centralized chunking in
 * `deleteVectorsByIdChunked` (≤100 ids/call); this test is the CI backstop
 * that keeps future callers from reaching the raw binding method directly
 * and re-introducing the class of bug.
 *
 * Allowed exemption (ONLY): lib/ai/embeddings.ts — the helper's own
 * implementation is necessarily the one legitimate `.deleteByIds(` call.
 * Do not add files here; route them through the helper instead.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");
const SCAN_DIRS = ["app", "lib", "src"];

const EXEMPT_FILES = new Set<string>(["lib/ai/embeddings.ts"]);

/** Matches a member call of the raw binding method (`VECTORIZE.deleteByIds(`,
 *  `index.deleteByIds(`, …). Deliberately does NOT match the D1 SQL helper
 *  `deleteByIdsChunked(` in src/workers/cron/daily.ts (bare call, different
 *  name) or `deleteVectorsByIdChunked(` — those are the sanctioned paths. */
const RAW_DELETE_CALL = /\.deleteByIds\(/;

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Vectorize delete convention — no raw deleteByIds outside the chunked helper", () => {
  it("finds no direct .deleteByIds( call outside lib/ai/embeddings.ts", () => {
    const offenders: string[] = [];
    for (const dir of SCAN_DIRS) {
      for (const file of listSourceFiles(join(REPO_ROOT, dir))) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        if (EXEMPT_FILES.has(rel)) continue;
        const src = readFileSync(file, "utf8");
        if (RAW_DELETE_CALL.test(src)) {
          const line = src.split("\n").findIndex((l) => RAW_DELETE_CALL.test(l)) + 1;
          offenders.push(`${rel}:${line}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the exempted helper still exists where the exemption points", () => {
    const src = readFileSync(join(REPO_ROOT, "lib/ai/embeddings.ts"), "utf8");
    expect(src).toContain("deleteVectorsByIdChunked");
    expect(src).toContain("VECTORIZE_DELETE_MAX_IDS = 100");
  });
});
