/**
 * GET /api/admin/ai-test
 *
 * Admin-only diagnostic that runs a single Workers AI categorization
 * against a synthetic batch of merchants. Returns the raw model output
 * AND the parsed result so you can tell at a glance whether:
 *   • the binding is reachable
 *   • the model is responding
 *   • our parser is recovering the JSON it returns
 *
 * Used to confirm AI is working without sitting through a Plaid sync.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden } from "@/lib/api-error";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import { categorizePlaidTransactions } from "@/lib/ai/categorize";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { aiResponseText } from "@/lib/ai/response-text";
import { withAiBudget } from "@/lib/ai/budget";

const SAMPLE = [
  { plaid_transaction_id: "test-1", merchant_name: "Starbucks",      amount: 4.50  },
  { plaid_transaction_id: "test-2", merchant_name: "United Airlines", amount: 320.00 },
  { plaid_transaction_id: "test-3", merchant_name: "Marriott Hotels", amount: 189.00 },
  { plaid_transaction_id: "test-4", merchant_name: "Whole Foods",     amount: 67.83 },
  { plaid_transaction_id: "test-5", merchant_name: "Spotify",         amount: 9.99  },
];

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // Defense-in-depth: require BOTH ADMIN_EMAIL and profiles.role='admin'
  // (not just the email), matching /api/admin/invite and the /admin/* gate.
  if (!(await isPlatformAdmin(user, env))) return forbidden();

  // 1) Direct binding sanity check — one tiny prompt.
  let directOk = false;
  let directResponse = "";
  let directError: string | null = null;
  try {
    const out = await withAiBudget(
      env,
      "admin_ai_test",
      () => env.AI.run("@cf/mistral/mistral-7b-instruct-v0.1", {
        messages:   [{ role: "user", content: "Reply with the single word: pong" }],
        max_tokens: 8,
      }, aiRunGatewayOpts("admin_ai_test", 0)) as Promise<{ response?: unknown }>,
      () => ({ response: undefined }),
    );
    directResponse = aiResponseText(out).trim();
    directOk = directResponse.length > 0;
  } catch (err) {
    directError = err instanceof Error ? err.message : String(err);
  }

  // 2) Real categorize call — uses the same code path the sync uses.
  const userCategories = await env.DB_CORE
    .prepare("SELECT name FROM categories WHERE user_id = ?")
    .bind(user.id)
    .all<{ name: string }>();
  const names = (userCategories.results ?? []).map((c) => c.name);

  const categorized = await categorizePlaidTransactions(SAMPLE, names, env);

  return NextResponse.json({
    timestamp:      new Date().toISOString(),
    binding:        env.AI ? "present" : "missing",
    directPing: {
      ok:       directOk,
      response: directResponse,
      error:    directError,
    },
    categorize: {
      validCategoryCount: names.length,
      sample:             SAMPLE.map((s) => ({
        merchant: s.merchant_name,
        result:   categorized.get(s.plaid_transaction_id) ?? null,
      })),
    },
  });
}
