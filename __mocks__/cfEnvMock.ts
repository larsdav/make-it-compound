/**
 * Cloudflare-environment mock helpers for jest tests.
 *
 * Mirrors what `@/lib/cf-context` exposes (env with D1 / KV / Queues /
 * R2 / Vectorize / AI bindings). Tests can either:
 *
 *   1. Use `createMockEnv()` to get a full env and inject it via:
 *        jest.mock("@/lib/cf-context", () => ({
 *          getEnvAsync: () => Promise.resolve(env),
 *          getEnv:      () => env,
 *        }));
 *
 *   2. Compose individual statements via `mockD1Statement()`.
 *
 * Every D1 method returns a chainable mock so:
 *     env.DB_CORE.prepare(sql).bind(...).first()
 *     env.DB_CORE.prepare(sql).bind(...).all()
 *     env.DB_CORE.prepare(sql).bind(...).run()
 * all work without per-test plumbing.
 */

export interface MockD1Statement {
  prepare: jest.Mock;
  bind:    jest.Mock;
  first:   jest.Mock;
  all:     jest.Mock;
  run:     jest.Mock;
}

export interface MockD1 {
  prepare: jest.Mock;
  batch:   jest.Mock;
  withSession: jest.Mock;
  exec:    jest.Mock;
  dump:    jest.Mock;
  _stmt:   MockD1Statement;
}

export function mockD1Statement(overrides: Partial<MockD1Statement> = {}): MockD1Statement {
  const stmt: MockD1Statement = {
    prepare: jest.fn(),
    bind:    jest.fn(),
    first:   jest.fn().mockResolvedValue(null),
    all:     jest.fn().mockResolvedValue({ results: [], meta: {}, success: true }),
    run:     jest.fn().mockResolvedValue({ success: true, meta: { changes: 0 } }),
    ...overrides,
  };
  // Chain bind/prepare → return the statement itself.
  stmt.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  return stmt;
}

export function mockD1Database(overrides: Partial<MockD1Statement> = {}): MockD1 {
  const stmt = mockD1Statement(overrides);
  const db: MockD1 = {
    prepare: jest.fn().mockReturnValue(stmt),
    batch:   jest.fn().mockResolvedValue([]),
    withSession: jest.fn(),
    exec:    jest.fn().mockResolvedValue({ count: 0, duration: 0 }),
    dump:    jest.fn().mockResolvedValue(new ArrayBuffer(0)),
    _stmt: stmt,
  };
  // withSession returns an object that itself has prepare/batch — wrap the
  // same statement so any code path through Sessions API still works.
  db.withSession.mockReturnValue({
    prepare: db.prepare,
    batch:   db.batch,
    getBookmark: jest.fn().mockReturnValue(null),
  });
  return db;
}

export interface MockKV {
  get:    jest.Mock;
  put:    jest.Mock;
  delete: jest.Mock;
  list:   jest.Mock;
}

export function mockKVNamespace(): MockKV {
  return {
    get:    jest.fn().mockResolvedValue(null),
    put:    jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    list:   jest.fn().mockResolvedValue({ keys: [], list_complete: true, cursor: undefined }),
  };
}

export function mockQueue() {
  return {
    send:      jest.fn().mockResolvedValue(undefined),
    sendBatch: jest.fn().mockResolvedValue(undefined),
  };
}

export function mockVectorize() {
  return {
    upsert:       jest.fn().mockResolvedValue({ mutationId: "test" }),
    query:        jest.fn().mockResolvedValue({ matches: [] }),
    deleteByIds:  jest.fn().mockResolvedValue({ mutationId: "test" }),
    describe:     jest.fn().mockResolvedValue({ vectorsCount: 0, dimensions: 768 }),
  };
}

export function mockAI() {
  return {
    run: jest.fn().mockResolvedValue({ response: "" }),
  };
}

export function mockR2() {
  return {
    put: jest.fn().mockResolvedValue({ etag: "test" }),
    get: jest.fn().mockResolvedValue(null),
    delete: jest.fn().mockResolvedValue(undefined),
    list: jest.fn().mockResolvedValue({ objects: [] }),
  };
}

export function createMockEnv() {
  return {
    DB_CORE:     mockD1Database(),
    DB_LEDGER:   mockD1Database(),
    DB_AUDIT:    mockD1Database(),
    DB_SESSIONS: mockD1Database(),
    DB_NOTIFS:   mockD1Database(),
    DB_CACHE:    mockD1Database(),
    KV_CACHE:    mockKVNamespace(),
    PLAID_QUEUE:  mockQueue(),
    BILLING_QUEUE: mockQueue(),
    EMAIL_QUEUE:  mockQueue(),
    FANOUT_QUEUE: mockQueue(),
    R2:           mockR2(),
    VECTORIZE:    mockVectorize(),
    AI:           mockAI(),
    // Vars
    AI_GATEWAY_URL: "https://gateway.test/v1/test/test",
    CLOUDFLARE_ACCOUNT_ID: "test-account",
    DB_CORE_ID:     "test-core",
    DB_LEDGER_ID:   "test-ledger",
    DB_AUDIT_ID:    "test-audit",
    DB_SESSIONS_ID: "test-sessions",
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon",
    // Secrets
    SUPABASE_JWT_SECRET: "test-jwt-secret",
    SUPABASE_SERVICE_ROLE_KEY: "test-service",
    DATA_ENCRYPTION_KEY: "0".repeat(64),
    HEALTH_CHECK_SECRET: "test-health",
    CLOUDFLARE_API_TOKEN: "test-api",
    RESEND_API_KEY: "test-resend",
    ADMIN_EMAIL: "admin@test.com",
    PLAID_CLIENT_ID: "test",
    PLAID_SECRET: "test",
    PLAID_WEBHOOK_SECRET: "test",
    PADDLE_API_KEY: "test-paddle-key",
    PADDLE_ENV: "sandbox",
    PADDLE_WEBHOOK_SECRET: "pdl_ntfset_test",
    PADDLE_CLIENT_TOKEN: "test_client_token",
    PADDLE_MONTHLY_PRICE_ID: "pri_monthly",
    PADDLE_ANNUAL_PRICE_ID: "pri_annual",
    PADDLE_COACH_STARTER_PRICE_ID: "pri_starter",
    PADDLE_COACH_GROWTH_PRICE_ID: "pri_growth",
    PADDLE_COACH_PRO_PRICE_ID: "pri_pro",
    PADDLE_COACH_SEAT_PRICE_ID: "pri_seat",
    FMP_API_KEY: undefined as string | undefined,
    PLAID_INVESTMENTS_ENABLED: undefined as string | undefined,
    PLAID_RECURRING_ENABLED: undefined as string | undefined,
  };
}

/**
 * Convenience: mock `@/lib/cf-context` to return the given env.
 *
 *   const env = createMockEnv();
 *   mockCfContext(env);
 *
 * Must be called BEFORE the module under test is imported (jest hoists
 * `jest.mock` automatically; this helper uses jest.mock under the hood).
 */
export function mockCfContext(env: ReturnType<typeof createMockEnv>) {
  jest.mock("@/lib/cf-context", () => ({
    getEnv:      () => env,
    getEnvAsync: () => Promise.resolve(env),
  }));
}
