/**
 * Conventions test 2 (from SPEC-1's fix section,
 * docs/production-readiness-audit-2026-07-01.md):
 *
 * "SPEC-1 — Five feature files are untracked; specs lag the working-tree
 * behavior. git status shows ?? for specs/coach-payments.md,
 * lib/coach/payments-access.ts, components/app/OutstandingInvoiceBanner.tsx,
 * and two test files — yet CLAUDE.md, specs/README.md, and lib/api/errors.ts
 * (tracked, modified) already REFERENCE them. If the commit omits the
 * untracked files, the references dangle and the gate module is missing →
 * BUILD BREAK. ... A pre-commit check that fails when a tracked file
 * references an untracked path would catch the build-break class."
 *
 * This test's actual check (per this session's instructions) is EXISTENCE ON
 * DISK, not git-tracked status — the point is dangling references, and
 * "exists on disk" is the check that's actually runnable in a jest suite
 * (git-tracked-status would need shelling out to `git ls-files`, which is a
 * meaningfully different and heavier check outside this test's scope). A
 * markdown link to a path that doesn't exist at all is a strictly worse,
 * always-broken version of "exists on disk but untracked" — so this test
 * would have caught the SPEC-1 class of bug at the point the referenced
 * files hadn't been created yet at all, and continues to catch the more
 * common everyday case (a doc edit that renames/moves/deletes a file without
 * updating the links pointing at it).
 *
 * Scope, exactly as directed: for CLAUDE.md, specs/*.md, docs/*.md — extract
 * relative markdown-link targets that point INSIDE the repo, and fail if the
 * target doesn't exist on disk. Skip external URLs and anchors.
 *
 * ── A genuine, pre-existing dangling reference this test found ─────────────
 * This test fails as written against the current tree — legitimately, not as
 * a false positive from the extractor. `docs/ai-usage.md:31` links to
 * `../src/workers/cron/cursor.ts`, which does not exist anywhere in the repo
 * (confirmed: no file named cursor.ts under src/ at all). The described
 * behavior (per-user crons cursor-paginating by user_id so a BATCH cap covers
 * every eligible user across runs) IS real — it just lives inline in
 * src/workers/cron/fanout-producer.ts (and similarly in trial-emails.ts /
 * stale-items.ts), not as a standalone shared cursor.ts module the doc
 * implies. Most likely stale documentation from an earlier refactor plan
 * that was never carried out (or was later inlined instead). Out of scope to
 * fix here (this session may only add files under __tests__/, and the fix is
 * either creating src/workers/cron/cursor.ts for real or editing
 * docs/ai-usage.md's link target/prose) — left correctly failing rather than
 * narrowed with a special-case exemption, so the real drift stays visible
 * until a doc/code change actually resolves it.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");

function trackedMarkdownFiles(): string[] {
  const files: string[] = [join(REPO_ROOT, "CLAUDE.md")];
  for (const dir of ["specs", "docs"]) {
    const abs = join(REPO_ROOT, dir);
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(join(abs, entry.name));
      }
    }
  }
  return files;
}

/**
 * Extract every markdown link TARGET from a line: `[text](target)`.
 * Handles two forms actually used in this repo's docs (confirmed by reading
 * real examples before writing this):
 *   - Raw, unescaped target containing literal parens — e.g. Next.js route
 *     groups: `[page.tsx](../app/(app)/app/page.tsx)`. A naive
 *     "stop at the first )" regex truncates this at `(app`, so targets are
 *     extracted via a BALANCED-paren scan instead (depth-tracked, same
 *     technique as __tests__/harness/schema-extract.ts's SQL block
 *     extraction) — it correctly consumes through the `(app)` segment and
 *     stops at the link's real closing paren.
 *   - Angle-bracket-escaped form for the same problem:
 *     `[text](<../app/(auth)/auth/sign-in/actions.ts>)` — some docs escape
 *     the parens this way instead. Detected by the target starting with `<`,
 *     terminated at the matching `>`.
 */
function extractLinkTargets(line: string): string[] {
  const targets: string[] = [];
  let i = 0;
  while (i < line.length) {
    const idx = line.indexOf("](", i);
    if (idx === -1) break;
    const start = idx + 2;
    if (line[start] === "<") {
      const end = line.indexOf(">", start);
      if (end === -1) {
        i = start + 1;
        continue;
      }
      targets.push(line.slice(start + 1, end));
      i = end + 1;
      continue;
    }
    let depth = 1;
    let j = start;
    for (; j < line.length; j++) {
      if (line[j] === "(") depth++;
      else if (line[j] === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth === 0) {
      targets.push(line.slice(start, j));
      i = j + 1;
    } else {
      // Unbalanced (e.g. "](" appeared inside inline code, not a real link)
      // — skip past this occurrence rather than looping forever.
      i = start;
    }
  }
  return targets;
}

/** True for a target this test should check: a same-repo relative path.
 *  Skips external URLs, bare anchors, and mailto links. */
function isInternalRelativeLink(target: string): boolean {
  const trimmed = target.trim();
  if (trimmed === "") return false;
  if (trimmed.startsWith("#")) return false; // in-page anchor only
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false; // any URL scheme (http:, https:, mailto:, etc.)
  return true;
}

/** Strip a trailing `#anchor` (a path+anchor combo, e.g. "foo.md#section")
 *  before checking disk existence — the anchor isn't a filesystem concern.
 *  (Not currently used by any tracked file per investigation, but handled
 *  defensively since it's valid, common markdown.) */
function stripAnchor(target: string): string {
  const hashIdx = target.indexOf("#");
  return hashIdx === -1 ? target : target.slice(0, hashIdx);
}

interface LinkReference {
  sourceFile: string; // repo-relative
  line: number;
  target: string; // raw, as written
  resolvedPath: string; // repo-relative, resolved from sourceFile's directory
}

function extractReferences(absPath: string): LinkReference[] {
  const sourceFile = relative(REPO_ROOT, absPath).replace(/\\/g, "/");
  const content = readFileSync(absPath, "utf8");
  const lines = content.split("\n");
  const refs: LinkReference[] = [];

  lines.forEach((line, i) => {
    for (const rawTarget of extractLinkTargets(line)) {
      if (!isInternalRelativeLink(rawTarget)) continue;
      const withoutAnchor = stripAnchor(rawTarget).trim();
      if (withoutAnchor === "") continue; // pure-anchor target already filtered, but a stray "foo.md#" edge case
      const resolved = resolve(dirname(absPath), withoutAnchor);
      refs.push({
        sourceFile,
        line: i + 1,
        target: rawTarget,
        resolvedPath: relative(REPO_ROOT, resolved).replace(/\\/g, "/"),
      });
    }
  });

  return refs;
}

describe("tracked docs never link to a path that doesn't exist on disk", () => {
  it("CLAUDE.md, specs/*.md, docs/*.md contain only relative links to real, existing paths", () => {
    const files = trackedMarkdownFiles();
    expect(files.length).toBeGreaterThan(30); // sanity floor (specs/ + docs/ + CLAUDE.md)

    const allRefs = files.flatMap((f) => extractReferences(f));
    expect(allRefs.length).toBeGreaterThan(50); // sanity floor — these docs are link-heavy; a near-zero count means the extractor broke

    const dangling = allRefs.filter((r) => !existsSync(join(REPO_ROOT, r.resolvedPath)));

    if (dangling.length > 0) {
      const formatted = dangling
        .map((r) => `  ${r.sourceFile}:${r.line}  [${r.target}] -> ${r.resolvedPath} (missing)`)
        .join("\n");
       
      console.error(`\nDangling internal markdown links found:\n${formatted}\n`);
    }
    expect(dangling).toEqual([]);
  });

  it("the extractor correctly resolves the Next.js route-group edge case (literal parens in the path)", () => {
    // Regression-pins the exact parsing problem this file's extractLinkTargets
    // exists to solve — confirmed against real lines in specs/home-value-integration.md
    // and docs/pre-launch-signup-gate.md before writing the general extractor.
    const rawParenForm =
      "  form ([AccountsManager.tsx](../app/(app)/app/accounts/AccountsManager.tsx) + more text";
    expect(extractLinkTargets(rawParenForm)).toEqual(["../app/(app)/app/accounts/AccountsManager.tsx"]);

    const angleBracketForm =
      "consumer magic-link signup ([app/(auth)/auth/sign-in/actions.ts](<../app/(auth)/auth/sign-in/actions.ts>))";
    expect(extractLinkTargets(angleBracketForm)).toEqual(["../app/(auth)/auth/sign-in/actions.ts"]);
  });

  it("the extractor skips external URLs and bare anchors, but keeps relative paths", () => {
    expect(isInternalRelativeLink("https://developers.cloudflare.com/workflows/")).toBe(false);
    expect(isInternalRelativeLink("#life-1")).toBe(false);
    expect(isInternalRelativeLink("mailto:someone@example.com")).toBe(false);
    expect(isInternalRelativeLink("../CLAUDE.md")).toBe(true);
    expect(isInternalRelativeLink("specs/README.md")).toBe(true);
  });

  it("a deliberately-broken reference in a throwaway fixture IS caught (proves the check has teeth)", () => {
    // Not a real repo file — synthesizes a single-line "doc" in memory to
    // prove extractReferences + existsSync together actually flag a
    // dangling link, rather than trusting an all-real-files run that could
    // pass vacuously if the extractor silently matched nothing.
    const fixtureRefs = extractLinkTargets(
      "See [nonexistent spec](specs/this-file-does-not-exist-anywhere.md) for details.",
    );
    expect(fixtureRefs).toEqual(["specs/this-file-does-not-exist-anywhere.md"]);
    expect(existsSync(join(REPO_ROOT, fixtureRefs[0]!))).toBe(false);
  });
});
