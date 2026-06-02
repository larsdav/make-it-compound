/**
 * Tests for lib/validate.ts — the validation middleware.
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import {
  validateBody,
  validateQuery,
  validateInput,
  validateResponse,
} from "@/lib/validate";

const sampleSchema = z.object({
  name:  z.string().min(1).max(50),
  age:   z.number().int().min(0).max(150),
  email: z.string().email().optional(),
});

function makeReq(body: unknown, opts: { contentLength?: number } = {}): NextRequest {
  const json = JSON.stringify(body);
  const headers = new Headers({ "content-type": "application/json" });
  if (opts.contentLength !== undefined) {
    headers.set("content-length", String(opts.contentLength));
  }
  return new NextRequest("http://localhost/x", { method: "POST", body: json, headers });
}

// ── validateBody ──────────────────────────────────────────────────────────────

describe("validateBody", () => {
  it("returns ok=true with parsed data on success", async () => {
    const req    = makeReq({ name: "Ada", age: 30 });
    const result = await validateBody(req, sampleSchema);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.name).toBe("Ada");
      expect(result.data.age).toBe(30);
    }
  });

  it("returns 400 with structured issues on validation failure", async () => {
    const req    = makeReq({ name: "", age: 200 });
    const result = await validateBody(req, sampleSchema);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(400);
      expect(result.issues.length).toBeGreaterThanOrEqual(2);
      const body = await result.response.json() as { error: string; issues: Array<{ path: string }> };
      expect(body.error).toBe("Validation failed.");
      expect(body.issues).toBeDefined();
      expect(body.issues.some((i: { path: string }) => i.path === "name")).toBe(true);
      expect(body.issues.some((i: { path: string }) => i.path === "age")).toBe(true);
    }
  });

  it("returns 400 when JSON is malformed", async () => {
    const headers = new Headers({ "content-type": "application/json" });
    const req     = new NextRequest("http://localhost/x", {
      method: "POST",
      body:   "{not json",
      headers,
    });
    const result = await validateBody(req, sampleSchema);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(400);
      const body = await result.response.json() as { error: string };
      expect(body.error).toBe("Invalid JSON.");
    }
  });

  it("returns 413 when content-length exceeds maxBytes", async () => {
    const req    = makeReq({ name: "x" }, { contentLength: 1_000_000 });
    const result = await validateBody(req, sampleSchema, { maxBytes: 1024 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it("accepts bodies within the size limit", async () => {
    const req    = makeReq({ name: "Ada", age: 30 }, { contentLength: 50 });
    const result = await validateBody(req, sampleSchema, { maxBytes: 1024 });
    expect(result.ok).toBe(true);
  });
});

// ── validateQuery ─────────────────────────────────────────────────────────────

describe("validateQuery", () => {
  const querySchema = z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/),
  });

  it("returns parsed query on success", () => {
    const sp     = new URLSearchParams("month=2026-05");
    const result = validateQuery(sp, querySchema);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.month).toBe("2026-05");
  });

  it("returns 400 with issues on failure", async () => {
    const sp     = new URLSearchParams("month=invalid");
    const result = validateQuery(sp, querySchema);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(400);
      const body = await result.response.json() as { issues: Array<{ path: string }> };
      expect(body.issues[0]!.path).toBe("month");
    }
  });
});

// ── validateInput ─────────────────────────────────────────────────────────────

describe("validateInput", () => {
  it("returns ok=true on success", () => {
    const r = validateInput({ name: "Ada", age: 30 }, sampleSchema);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.name).toBe("Ada");
  });

  it("returns the first issue's message as the error", () => {
    const r = validateInput({ name: "", age: -1 }, sampleSchema);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.length).toBeGreaterThan(0);
      expect(r.issues.length).toBeGreaterThanOrEqual(2);
    }
  });
});

// ── validateResponse ──────────────────────────────────────────────────────────

describe("validateResponse", () => {
  it("returns the value on success", () => {
    const value = { name: "Ada", age: 30 };
    expect(validateResponse(value, sampleSchema)).toEqual(value);
  });

  it("throws when throwOnFail=true", () => {
    expect(() => validateResponse({ name: "" }, sampleSchema, { throwOnFail: true })).toThrow(
      /Response failed schema validation/
    );
  });

  it("returns the raw value when throwOnFail=false and logs", () => {
    const spy   = jest.spyOn(console, "error").mockImplementation(() => {});
    const value = { name: "", age: -1 } as unknown;
    const r     = validateResponse(value, sampleSchema, { throwOnFail: false });
    expect(r).toEqual(value);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
