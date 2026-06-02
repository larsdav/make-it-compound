/**
 * Unit tests for lib/log.ts
 *
 * The logger is the single seam between app code and our log surfaces
 * (Workers tail + Sentry). Its contracts are load-bearing:
 *   - sensitive keys are redacted recursively before emit
 *   - Errors are serialised to { name, msg, stack? }
 *   - child() merges base fields into every emission
 *   - JSON shape is { lvl, ts, evt, ...fields }
 */

import { logger } from "@/lib/log";

type ConsoleSpy = jest.SpyInstance<void, unknown[]>;

let spies: { debug: ConsoleSpy; info: ConsoleSpy; warn: ConsoleSpy; error: ConsoleSpy };

beforeEach(() => {
  spies = {
    debug: jest.spyOn(console, "debug").mockImplementation(() => {}),
    info:  jest.spyOn(console, "info" ).mockImplementation(() => {}),
    warn:  jest.spyOn(console, "warn" ).mockImplementation(() => {}),
    error: jest.spyOn(console, "error").mockImplementation(() => {}),
  };
});

afterEach(() => {
  for (const s of Object.values(spies)) s.mockRestore();
});

function lastJson(spy: ConsoleSpy): Record<string, unknown> {
  expect(spy).toHaveBeenCalled();
  const lastCall = spy.mock.calls[spy.mock.calls.length - 1]!;
  return JSON.parse(lastCall[0] as string) as Record<string, unknown>;
}

describe("logger basic shape", () => {
  it("emits structured JSON to console.info on info()", () => {
    logger.info("widget.created", { widgetId: "w_1" });
    const line = lastJson(spies.info);
    expect(line.lvl).toBe("info");
    expect(line.evt).toBe("widget.created");
    expect(line.widgetId).toBe("w_1");
    expect(typeof line.ts).toBe("string");
    expect(line.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("routes each level to the matching console method", () => {
    logger.debug("e1");
    logger.info ("e2");
    logger.warn ("e3");
    logger.error("e4");
    expect(spies.debug).toHaveBeenCalledTimes(1);
    expect(spies.info ).toHaveBeenCalledTimes(1);
    expect(spies.warn ).toHaveBeenCalledTimes(1);
    expect(spies.error).toHaveBeenCalledTimes(1);
  });
});

describe("redaction", () => {
  it("redacts top-level sensitive keys", () => {
    logger.info("x", {
      access_token: "secret-1",
      api_key:      "secret-2",
      password:     "secret-3",
      authorization:"Bearer foo",
      cookie:       "sid=abc",
      benign:       "ok",
    });
    const line = lastJson(spies.info);
    expect(line.access_token).toBe("[REDACTED]");
    expect(line.api_key).toBe("[REDACTED]");
    expect(line.password).toBe("[REDACTED]");
    expect(line.authorization).toBe("[REDACTED]");
    expect(line.cookie).toBe("[REDACTED]");
    expect(line.benign).toBe("ok");
  });

  it("redacts nested sensitive keys", () => {
    logger.info("x", { ctx: { plaid: { access_token: "shh" }, ok: 1 } });
    const line = lastJson(spies.info);
    expect((line.ctx as { plaid: { access_token: string } }).plaid.access_token).toBe("[REDACTED]");
    expect((line.ctx as { ok: number }).ok).toBe(1);
  });

  it("handles arrays of objects", () => {
    logger.info("x", { items: [{ token: "a" }, { token: "b" }] });
    const line = lastJson(spies.info);
    const items = line.items as Array<{ token: string }>;
    expect(items[0]!.token).toBe("[REDACTED]");
    expect(items[1]!.token).toBe("[REDACTED]");
  });

  it("does not crash on circular references", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    expect(() => logger.info("x", { a })).not.toThrow();
    const line = lastJson(spies.info);
    expect(((line.a as Record<string, unknown>).self as unknown)).toBe("[Circular]");
  });
});

describe("Error serialisation", () => {
  it("serialises Error instances to { name, msg }", () => {
    const err = new Error("boom");
    logger.error("plaid.sync_failed", { err });
    const line = lastJson(spies.error);
    const e = line.err as { name: string; msg: string };
    expect(e.name).toBe("Error");
    expect(e.msg).toBe("boom");
  });

  it("preserves non-Error values verbatim", () => {
    logger.error("x", { err: "string error" });
    const line = lastJson(spies.error);
    expect(line.err).toBe("string error");
  });
});

describe("child loggers", () => {
  it("merges base fields into every emission", () => {
    const child = logger.child({ module: "plaid.sync", requestId: "r1" });
    child.warn("retry", { attempt: 3 });
    const line = lastJson(spies.warn);
    expect(line.module).toBe("plaid.sync");
    expect(line.requestId).toBe("r1");
    expect(line.attempt).toBe(3);
    expect(line.evt).toBe("retry");
  });

  it("call-site fields override base fields on conflict", () => {
    const child = logger.child({ module: "a" });
    child.info("x", { module: "b" });
    const line = lastJson(spies.info);
    expect(line.module).toBe("b");
  });

  it("nested child() merges all the way up", () => {
    const c1 = logger.child({ a: 1 });
    const c2 = c1.child({ b: 2 });
    c2.info("x");
    const line = lastJson(spies.info);
    expect(line.a).toBe(1);
    expect(line.b).toBe(2);
  });
});

describe("emission safety", () => {
  it("never throws when fields contain BigInt (un-stringifiable)", () => {
    expect(() => logger.info("x", { big: BigInt(1) as unknown as number })).not.toThrow();
    // Either an error fallback line lands, or the call is silently skipped.
    // Both are acceptable — the contract is "do not throw".
  });

  it("warn/error emit is synchronous — Sentry forward never blocks the caller", () => {
    // The forward path is wrapped in `void (async () => …)()` so the
    // logger call must return synchronously regardless of how slow the
    // async dispatch turns out to be. If a future refactor accidentally
    // awaits inside the synchronous code path, this assertion catches it
    // because the returned value would be a Promise instead of undefined.
    const ret = logger.error("x.fast_path", { err: new Error("boom") });
    expect(ret).toBeUndefined();
  });
});
