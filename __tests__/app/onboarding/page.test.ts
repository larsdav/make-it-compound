/**
 * Tests for the onboarding page-level redirect logic.
 *
 * Regression: a user with `onboarding_completed_at` set but no remaining
 * accounts (e.g. disconnected the only bank) used to be bounced from
 * /app/onboarding straight back to /app, producing the "Get started" flash
 * on the empty-state CTA on /app. The page should now let them re-enter
 * the wizard from step 0.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

let user: { id: string; email: string } | null = { id: "user-1", email: "u@example.com" };
jest.mock("@/lib/auth/server", () => ({
  createClient: async () => ({
    auth: { getUser: jest.fn(async () => ({ data: { user }, error: null })) },
  }),
}));

const mockRedirect = jest.fn((url: string) => { throw new Error(`REDIRECT:${url}`); });
jest.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url) }));

// Mock the wizard as a tagged sentinel so we can find its props in the
// returned JSX tree without React having to render anything.
jest.mock("@/app/(app)/app/onboarding/OnboardingWizard", () => ({
  __esModule: true,
  default: function OnboardingWizardMock() { return null; },
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const WizardSentinel = require("@/app/(app)/app/onboarding/OnboardingWizard").default;

interface ReactElementLike { type: unknown; props?: Record<string, unknown> & { children?: unknown } }
function findWizardProps(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  const el = node as ReactElementLike;
  if (el.type === WizardSentinel) return el.props ?? {};
  const children = el.props?.children;
  if (Array.isArray(children)) {
    for (const c of children) {
      const found = findWizardProps(c);
      if (found) return found;
    }
  } else if (children) {
    return findWizardProps(children);
  }
  return null;
}

type ProfileRow = {
  full_name: string | null;
  monthly_income_cents: number | null;
  household_size: number | null;
  onboarding_step: number;
  onboarding_completed_at: string | null;
} | null;

let profileRow: ProfileRow = null;
let accountCount = 0;
let budgetCount = 0;

beforeEach(() => {
  jest.clearAllMocks();
  user = { id: "user-1", email: "u@example.com" };
  profileRow = null;
  accountCount = 0;
  budgetCount = 0;

  const stmt = env.DB_CORE._stmt;
  let lastSql = "";
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastSql = sql;
    return stmt;
  });
  stmt.bind.mockImplementation(() => stmt);
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("FROM profiles")) return profileRow;
    if (lastSql.includes("FROM accounts")) return { n: accountCount };
    if (lastSql.includes("FROM budgets")) return { n: budgetCount };
    return null;
  });
});

import OnboardingPage from "@/app/(app)/app/onboarding/page";

describe("OnboardingPage redirect logic", () => {
  it("redirects unauthenticated users to sign-in", async () => {
    user = null;
    await expect(OnboardingPage()).rejects.toThrow("REDIRECT:/auth/sign-in");
  });

  it("redirects to /app when onboarding is completed AND user has accounts", async () => {
    profileRow = {
      full_name: "Jane",
      monthly_income_cents: 500000,
      household_size: 2,
      onboarding_step: 4,
      onboarding_completed_at: "2026-05-01T00:00:00Z",
    };
    accountCount = 3;
    await expect(OnboardingPage()).rejects.toThrow("REDIRECT:/app");
  });

  it("re-enters the wizard at step 0 when completed but no accounts remain", async () => {
    profileRow = {
      full_name: "Jane",
      monthly_income_cents: 500000,
      household_size: 2,
      onboarding_step: 4,
      onboarding_completed_at: "2026-05-01T00:00:00Z",
    };
    accountCount = 0;

    const tree = await OnboardingPage();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(findWizardProps(tree)).toMatchObject({
      initialStep: 0,
      hasAccounts: false,
    });
  });

  it("resumes on the recorded step for incomplete users", async () => {
    profileRow = {
      full_name: null,
      monthly_income_cents: null,
      household_size: null,
      onboarding_step: 2,
      onboarding_completed_at: null,
    };
    accountCount = 0;

    const tree = await OnboardingPage();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(findWizardProps(tree)).toMatchObject({ initialStep: 2 });
  });
});
