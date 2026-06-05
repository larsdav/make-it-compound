import { CacheService } from "@/lib/db/cache-service";

function makeKv() {
  const store: Record<string, string> = {};
  return {
    get: jest.fn(async (key: string, _type?: string) => {
      const raw = store[key];
      return raw !== undefined ? JSON.parse(raw) : null;
    }),
    put: jest.fn(async (key: string, value: string, _opts?: object) => {
      store[key] = value;
    }),
    delete: jest.fn(async (key: string) => {
      delete store[key];
    }),
    list: jest.fn(async ({ prefix = "", cursor }: { prefix?: string; cursor?: string }) => {
      void cursor;
      const keys = Object.keys(store)
        .filter((k) => k.startsWith(prefix))
        .map((k) => ({ name: k }));
      return { keys, list_complete: true, cursor: "" };
    }),
    _store: store,
  };
}

describe("CacheService — instance methods", () => {
  let kv: ReturnType<typeof makeKv>;
  let cache: CacheService;

  beforeEach(() => {
    kv = makeKv();
    cache = new CacheService(kv as never);
  });

  describe("get", () => {
    it("returns null when the key does not exist", async () => {
      kv.get.mockResolvedValueOnce(null);
      expect(await cache.get("missing")).toBeNull();
    });

    it("returns the parsed value when the key exists", async () => {
      kv.get.mockResolvedValueOnce({ foo: "bar" });
      expect(await cache.get<{ foo: string }>("my-key")).toEqual({ foo: "bar" });
    });

    it("calls kv.get with the key and 'json' format", async () => {
      kv.get.mockResolvedValueOnce(null);
      await cache.get("test-key");
      expect(kv.get).toHaveBeenCalledWith("test-key", "json");
    });
  });

  describe("set", () => {
    it("JSON-serializes and stores the value", async () => {
      await cache.set("my-key", { x: 42 });
      expect(kv.put).toHaveBeenCalledWith("my-key", JSON.stringify({ x: 42 }), { expirationTtl: undefined });
    });

    it("passes the TTL to kv.put when provided", async () => {
      await cache.set("my-key", "hello", 300);
      expect(kv.put).toHaveBeenCalledWith("my-key", '"hello"', { expirationTtl: 300 });
    });

    it("stores primitives correctly", async () => {
      await cache.set("num", 99);
      expect(kv.put).toHaveBeenCalledWith("num", "99", expect.anything());
    });
  });

  describe("delete", () => {
    it("calls kv.delete with the key", async () => {
      await cache.delete("my-key");
      expect(kv.delete).toHaveBeenCalledWith("my-key");
    });
  });

  describe("deletePrefix", () => {
    it("deletes all keys matching the prefix", async () => {
      kv._store["balance:cache:user1:acct1"] = '"100"';
      kv._store["balance:cache:user1:acct2"] = '"200"';
      kv._store["plaid:cursor:user1"] = '"cursor"';

      const deleted = await cache.deletePrefix("balance:cache:user1:");
      expect(deleted).toBe(2);
      expect(kv.delete).toHaveBeenCalledTimes(2);
    });

    it("returns 0 when no keys match the prefix", async () => {
      const deleted = await cache.deletePrefix("no-match:");
      expect(deleted).toBe(0);
    });

    it("handles an empty KV store", async () => {
      const deleted = await cache.deletePrefix("anything:");
      expect(deleted).toBe(0);
    });
  });
});

describe("CacheService — static key helpers", () => {
  it("balanceKey returns a namespaced key with userId and accountId", () => {
    expect(CacheService.balanceKey("u1", "a1")).toBe("balance:cache:u1:a1");
  });

  it("plaidCursorKey returns a namespaced key with userId", () => {
    expect(CacheService.plaidCursorKey("u1")).toBe("plaid:cursor:u1");
  });

  it("plaidRetryKey returns a namespaced key with itemId", () => {
    expect(CacheService.plaidRetryKey("item-123")).toBe("plaid:retry:item-123");
  });

  it("coachPublicProfileKey returns a namespaced key with coachId", () => {
    expect(CacheService.coachPublicProfileKey("coach-456")).toBe("coach:profile:public:coach-456");
  });

  it("jwksKey returns a fixed key", () => {
    expect(CacheService.jwksKey()).toBe("kv:jwks:supabase");
  });

  it("healthMetadataKey returns a fixed key", () => {
    expect(CacheService.healthMetadataKey()).toBe("health:metadata");
  });

  it("ledgerRegistryKey returns a fixed key", () => {
    expect(CacheService.ledgerRegistryKey()).toBe("ledger:db:registry");
  });

  it("maintenanceKey returns a fixed key", () => {
    expect(CacheService.maintenanceKey()).toBe("app:maintenance:active");
  });

  it("BALANCE_TTL is 300 seconds", () => {
    expect(CacheService.BALANCE_TTL).toBe(300);
  });

  it("PLAID_CURSOR_TTL is 30 days in seconds", () => {
    expect(CacheService.PLAID_CURSOR_TTL).toBe(86400 * 30);
  });

  it("COACH_PUBLIC_PROFILE_TTL is 1 hour in seconds", () => {
    expect(CacheService.COACH_PUBLIC_PROFILE_TTL).toBe(3600);
  });

  it("JWKS_TTL is 1 hour in seconds", () => {
    expect(CacheService.JWKS_TTL).toBe(3600);
  });

  it("all keys use ':' as delimiter, never '/'", () => {
    const keys = [
      CacheService.balanceKey("u", "a"),
      CacheService.plaidCursorKey("u"),
      CacheService.plaidRetryKey("i"),
      CacheService.coachPublicProfileKey("c"),
      CacheService.jwksKey(),
      CacheService.healthMetadataKey(),
      CacheService.ledgerRegistryKey(),
      CacheService.maintenanceKey(),
    ];
    for (const key of keys) {
      expect(key).not.toContain("/");
    }
  });
});
