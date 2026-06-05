import { toUserMessage } from "@/lib/errors";

describe("toUserMessage", () => {
  it("returns fallback for non-Error primitives", () => {
    expect(toUserMessage(42)).toBe("Something went wrong. Please try again.");
    expect(toUserMessage(true)).toBe("Something went wrong. Please try again.");
    expect(toUserMessage("raw string")).toBe("Something went wrong. Please try again.");
  });

  it("returns custom fallback when provided", () => {
    expect(toUserMessage(42, "Custom error")).toBe("Custom error");
  });

  it("matches unique constraint errors", () => {
    expect(toUserMessage(new Error("UNIQUE constraint failed: users.email"))).toBe(
      "That value already exists. Please use a different one."
    );
  });

  it("matches duplicate key errors (case-insensitive)", () => {
    expect(toUserMessage(new Error("Duplicate entry for key 'PRIMARY'"))).toBe(
      "That value already exists. Please use a different one."
    );
  });

  it("matches foreign key constraint errors", () => {
    expect(toUserMessage(new Error("FOREIGN KEY constraint failed"))).toBe(
      "This item is referenced elsewhere and cannot be changed."
    );
  });

  it("matches 'violates' (Postgres-style) constraint errors", () => {
    expect(toUserMessage(new Error("violates not-null constraint"))).toBe(
      "This item is referenced elsewhere and cannot be changed."
    );
  });

  it("matches not found / no rows errors", () => {
    expect(toUserMessage(new Error("row not found"))).toBe(
      "The requested item could not be found."
    );
    expect(toUserMessage(new Error("no rows returned"))).toBe(
      "The requested item could not be found."
    );
  });

  it("matches permission / policy / RLS / unauthorized errors", () => {
    expect(toUserMessage(new Error("permission denied for table users"))).toBe(
      "You don't have permission to do that."
    );
    expect(toUserMessage(new Error("row-level security policy violation"))).toBe(
      "You don't have permission to do that."
    );
    expect(toUserMessage(new Error("rls policy blocked this operation"))).toBe(
      "You don't have permission to do that."
    );
    expect(toUserMessage(new Error("Unauthorized"))).toBe(
      "You don't have permission to do that."
    );
  });

  it("matches JWT/token/session errors", () => {
    expect(toUserMessage(new Error("JWT expired"))).toBe(
      "Your session has expired. Please sign in again."
    );
    expect(toUserMessage(new Error("invalid token signature"))).toBe(
      "Your session has expired. Please sign in again."
    );
    expect(toUserMessage(new Error("session expired"))).toBe(
      "Your session has expired. Please sign in again."
    );
  });

  it("matches network/fetch/timeout errors", () => {
    expect(toUserMessage(new Error("network error"))).toBe(
      "Network error. Please check your connection and try again."
    );
    expect(toUserMessage(new Error("fetch failed: connection refused"))).toBe(
      "Network error. Please check your connection and try again."
    );
    expect(toUserMessage(new Error("request timeout after 30s"))).toBe(
      "Network error. Please check your connection and try again."
    );
  });

  it("returns fallback for unrecognized error messages", () => {
    expect(toUserMessage(new Error("some unexpected internal error XYZ"))).toBe(
      "Something went wrong. Please try again."
    );
  });

  it("handles plain objects with a message property", () => {
    const obj = { message: "UNIQUE constraint failed" };
    expect(toUserMessage(obj)).toBe(
      "That value already exists. Please use a different one."
    );
  });

  it("handles null gracefully — returns fallback", () => {
    expect(toUserMessage(null)).toBe("Something went wrong. Please try again.");
  });
});
