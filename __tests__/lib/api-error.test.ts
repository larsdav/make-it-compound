import {
  apiError,
  unauthorized,
  forbidden,
  notFound,
  badRequest,
  rateLimited,
  serverError,
} from "@/lib/api-error";

describe("apiError", () => {
  it("returns the given HTTP status", () => {
    const res = apiError(422, "Unprocessable");
    expect(res.status).toBe(422);
  });

  it("body always contains { error: message }", async () => {
    const res = apiError(400, "Something went wrong");
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Something went wrong");
  });

  it("body includes code when provided", async () => {
    const res = apiError(400, "Bad", { code: "bad_request" });
    const body = await res.json() as { code: string };
    expect(body.code).toBe("bad_request");
  });

  it("body excludes code when not provided", async () => {
    const res = apiError(400, "Bad");
    const body = await res.json() as Record<string, unknown>;
    expect(body).not.toHaveProperty("code");
  });

  it("body includes issues when provided", async () => {
    const issues = [{ message: "required" }];
    const res = apiError(400, "Invalid", { issues });
    const body = await res.json() as { issues: unknown };
    expect(body.issues).toEqual(issues);
  });

  it("merges extra fields into the body", async () => {
    const res = apiError(401, "Unauthorized", { extra: { stepUpUrl: "/mfa" } });
    const body = await res.json() as { stepUpUrl: string };
    expect(body.stepUpUrl).toBe("/mfa");
  });

  it("response Content-Type is application/json", () => {
    const res = apiError(500, "Oops");
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("forwards custom headers", () => {
    const res = apiError(429, "Too many", { headers: { "Retry-After": "60" } });
    expect(res.headers.get("Retry-After")).toBe("60");
  });
});

describe("convenience helpers", () => {
  it("unauthorized → 401 with code=unauthorized", async () => {
    const res = unauthorized();
    expect(res.status).toBe(401);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("unauthorized");
  });

  it("unauthorized accepts a custom message", async () => {
    const res = unauthorized("Session expired");
    const body = await res.json() as { error: string };
    expect(body.error).toBe("Session expired");
  });

  it("forbidden → 403 with code=forbidden", async () => {
    const res = forbidden();
    expect(res.status).toBe(403);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("forbidden");
  });

  it("notFound → 404 with code=not_found", async () => {
    const res = notFound();
    expect(res.status).toBe(404);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("not_found");
  });

  it("badRequest → 400 with code=bad_request", async () => {
    const res = badRequest();
    expect(res.status).toBe(400);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("bad_request");
  });

  it("badRequest passes issues through", async () => {
    const res = badRequest("Validation failed", [{ message: "required" }]);
    const body = await res.json() as { issues: unknown };
    expect(body.issues).toEqual([{ message: "required" }]);
  });

  it("rateLimited → 429 with Retry-After header", () => {
    const res = rateLimited(60);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
  });

  it("rateLimited body has code=rate_limited", async () => {
    const res = rateLimited(30);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("rate_limited");
  });

  it("serverError → 500 with code=server_error", async () => {
    const res = serverError();
    expect(res.status).toBe(500);
    const body = await res.json() as { code: string };
    expect(body.code).toBe("server_error");
  });
});
