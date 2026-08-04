/**
 * Tripwire: no client surface may put a RAW error value on screen.
 *
 * The contract (CLAUDE.md §Active contracts, lib/errors/messages.ts): log the
 * detail, show the user a constant — *what happened → what it means → what to
 * do*. A raw `err.message` is never that. It leaks internals ("D1_ERROR:
 * internal error; reference = 8f2c…"), browser strings ("Failed to fetch"), or
 * framework text (`Server Action "401d5e12…" was not found on the server.`)
 * into the UI.
 *
 * Found by audit 2026-08-04 in the consumer + coach billing cancel flows and
 * the admin orphaned-items actions: each did
 * `throw new Error(data.error ?? "…")` and then `catch (e) =>
 * setError(e.message)`, so the curated fallback only applied when the throw
 * wasn't an Error — which a fetch failure always is. Fixed by handling the
 * API's own (curated) message inline and reserving the catch for constants.
 *
 * This scans source rather than behavior because the failure mode is a
 * copy/paste pattern, not a code path any single test would exercise.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["app", "components"];

/** `setError(…)` / `toast.error(…)` and friends — anything that renders. */
const DISPLAY_CALL = /(setError|setServerError|setAddError|setFormError|toast\.error|toast\.warning)\s*\(/g;

/** A raw error value: `e.message`, `String(err)`, `JSON.stringify(...)`. */
const RAW_ERROR = /\b(?:err|e|error|ex|cause)\s*\.\s*message\b|\bString\(\s*(?:err|e|error|ex)\s*\)|\bJSON\.stringify\(/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".tsx") || full.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Extract the balanced argument list of the call starting at `open`. */
function argsAt(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return "";
}

describe("no raw error text reaches the user", () => {
  const offenders: string[] = [];
  let clientFilesScanned = 0;
  let displayCallsScanned = 0;

  for (const root of ROOTS) {
    for (const file of walk(root)) {
      const src = readFileSync(file, "utf8");
      // Client components only — server code returning a raw string is caught
      // by its own review path, and this rule is about rendered copy.
      if (!src.slice(0, 60).includes('"use client"')) continue;
      clientFilesScanned++;

      for (const m of src.matchAll(DISPLAY_CALL)) {
        displayCallsScanned++;
        const open = m.index! + m[0].length - 1;
        const args = argsAt(src, open);
        if (RAW_ERROR.test(args)) {
          const line = src.slice(0, m.index!).split("\n").length;
          offenders.push(`${file}:${line}  ${m[1]}(${args.replace(/\s+/g, " ").slice(0, 80)})`);
        }
      }
    }
  }

  // Without this, deleting the walker (or breaking the "use client" sniff)
  // would turn the rule below into a green no-op.
  it("actually scanned the client surface", () => {
    expect(clientFilesScanned).toBeGreaterThan(100);
    expect(displayCallsScanned).toBeGreaterThan(100);
  });

  it("detects the pattern it is meant to catch", () => {
    const sample = 'setError(e instanceof Error ? e.message : "Could not cancel your subscription.");';
    const call = [...sample.matchAll(DISPLAY_CALL)][0]!;
    expect(RAW_ERROR.test(argsAt(sample, call.index! + call[0].length - 1))).toBe(true);
  });

  it("never passes err.message (or String(err)) to a user-facing display call", () => {
    expect(offenders).toEqual([]);
  });
});

/**
 * The client-side scan above wouldn't have caught the auth leak: the raw string
 * was put into the `error` field SERVER-side and only rendered later. Auth
 * actions returned Supabase's own text ("email rate limit exceeded") to the
 * signup/sign-in forms. So scan what actions return, too.
 */
describe("server actions never return a provider's raw error text", () => {
  /** `error: <expr>` where the expression reads `.message` off a caught error. */
  const RAW_ERROR_FIELD = /\berror:\s*[^,\n}]*\b(?:err|e|error|ex)\s*\.\s*message\b/;

  const offenders: string[] = [];
  let actionFilesScanned = 0;

  for (const root of ROOTS) {
    for (const file of walk(root)) {
      const src = readFileSync(file, "utf8");
      if (!src.includes('"use server"')) continue;
      actionFilesScanned++;
      src.split("\n").forEach((line, i) => {
        // `message: error.message` inside a log call is fine — that's a log
        // field, not user-facing copy. Only an `error:` field is in scope.
        if (RAW_ERROR_FIELD.test(line)) offenders.push(`${file}:${i + 1}  ${line.trim().slice(0, 90)}`);
      });
    }
  }

  it("actually scanned the action surface", () => {
    expect(actionFilesScanned).toBeGreaterThan(10);
  });

  it("detects the pattern it is meant to catch", () => {
    expect(RAW_ERROR_FIELD.test('error: error.message ?? "Too many requests.",')).toBe(true);
    // Must not fire on logging, or on a constant whose name merely starts "message".
    expect(RAW_ERROR_FIELD.test('log.warn("otp_rejected", { message: error.message });')).toBe(false);
    expect(RAW_ERROR_FIELD.test("error: COACH_ERRORS.messageSendFailed,")).toBe(false);
  });

  it("returns a curated constant instead", () => {
    expect(offenders).toEqual([]);
  });
});
