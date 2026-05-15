/**
 * Shared Supabase mock builder. Returns a chainable mock client where every
 * method call returns the mock itself so you can chain .from().select().eq() etc.
 * Override `mockReturnValue` on individual methods in each test as needed.
 */

export type MockSupabaseQuery = {
  select: jest.Mock;
  insert: jest.Mock;
  update: jest.Mock;
  delete: jest.Mock;
  upsert: jest.Mock;
  eq: jest.Mock;
  neq: jest.Mock;
  in: jest.Mock;
  gte: jest.Mock;
  lte: jest.Mock;
  gt: jest.Mock;
  lt: jest.Mock;
  order: jest.Mock;
  limit: jest.Mock;
  range: jest.Mock;
  single: jest.Mock;
  maybeSingle: jest.Mock;
  or: jest.Mock;
  not: jest.Mock;
};

export function createMockQuery(overrides: Partial<MockSupabaseQuery> = {}): MockSupabaseQuery {
  const chain: MockSupabaseQuery = {
    select: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    upsert: jest.fn(),
    eq: jest.fn(),
    neq: jest.fn(),
    in: jest.fn(),
    gte: jest.fn(),
    lte: jest.fn(),
    gt: jest.fn(),
    lt: jest.fn(),
    order: jest.fn(),
    limit: jest.fn(),
    range: jest.fn(),
    single: jest.fn(),
    maybeSingle: jest.fn(),
    or: jest.fn(),
    not: jest.fn(),
    ...overrides,
  };

  // Make every method return the chain by default (for chaining)
  Object.values(chain).forEach((fn) => {
    if ((fn as jest.Mock).mockReturnValue) {
      (fn as jest.Mock).mockReturnValue(chain);
    }
  });

  return chain;
}

export type MockAuth = {
  getUser: jest.Mock;
  signInWithOtp: jest.Mock;
  signOut: jest.Mock;
  exchangeCodeForSession: jest.Mock;
};

export function createMockAuth(user: object | null = null): MockAuth {
  return {
    getUser: jest.fn().mockResolvedValue({ data: { user }, error: null }),
    signInWithOtp: jest.fn().mockResolvedValue({ data: {}, error: null }),
    signOut: jest.fn().mockResolvedValue({ error: null }),
    exchangeCodeForSession: jest.fn().mockResolvedValue({ data: {}, error: null }),
  };
}

export function createMockSupabaseClient(
  user: object | null = null,
  queryDefaults: Partial<MockSupabaseQuery> = {}
) {
  const query = createMockQuery(queryDefaults);
  const auth = createMockAuth(user);

  return {
    from: jest.fn().mockReturnValue(query),
    auth,
    _query: query,
    _auth: auth,
  };
}
