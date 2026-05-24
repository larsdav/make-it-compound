import { qk, queryClient } from "@/api/queryClient";

describe("queryClient", () => {
  it("uses the configured default staleTime", () => {
    expect(queryClient.getDefaultOptions().queries?.staleTime).toBe(60_000);
  });
  it("disables retry on mutations to surface server errors immediately", () => {
    expect(queryClient.getDefaultOptions().mutations?.retry).toBe(0);
  });
});

describe("qk (query key catalog)", () => {
  it("returns stable keys for accounts", () => {
    expect(qk.accounts.all).toEqual(["accounts"]);
    expect(qk.accounts.detail("abc")).toEqual(["accounts", "abc"]);
  });
  it("includes filters in transactions list key (cache hits scope to filter set)", () => {
    const a = qk.transactions.list({ accountId: "x" });
    const b = qk.transactions.list({ accountId: "x" });
    const c = qk.transactions.list({ accountId: "y" });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });
  it("version key changes when version arg changes", () => {
    expect(qk.version("ios", "1.0.0")).not.toEqual(qk.version("ios", "1.1.0"));
  });
});
