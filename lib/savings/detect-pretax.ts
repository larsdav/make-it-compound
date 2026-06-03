/**
 * Pre-tax detection — turn Plaid signals into a suggested paycheck breakdown
 * the user confirms with one tap, so they never hand-enter numbers that go
 * stale. See [[lib/savings/pretax]] for the buckets and [[lib/savings-rate]]
 * for how they fold into the rate.
 *
 * Two layers, by what data we actually have:
 *
 *   1. `detectPretaxFromInflows` (pure, this file) — maps per-account monthly
 *      contribution inflows to the 401k / HSA buckets. ACTIVATION-READY: it's
 *      fed by Investments Transactions rows, the product flagged as a TODO in
 *      [[lib/plaid/investments]] ($0.35/account). Until that sync lands the
 *      inflow array is empty and this returns confidence "none" cleanly.
 *
 *   2. `suggestPretaxAccounts` (server) — works TODAY with only balances: finds
 *      linked retirement/HSA accounts and nudges the user to complete their
 *      paycheck. It can't see contribution amounts (we don't store balance
 *      history), so it surfaces presence, not figures.
 *
 * Employer match is never auto-detected — it isn't a distinguishable cash flow
 * — so it always stays user-entered. We say so in the confirm copy.
 *
 * IRA / Roth / taxable contributions are deliberately EXCLUDED here: those move
 * from a checking account, so they already appear in net cash flow and are
 * counted as "cash saved". Counting them again would double-count.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

/** Account subtypes whose inflows are genuinely PRE-tax (invisible to net flow). */
const PRETAX_401K_SUBTYPES = new Set(["401k", "401a", "403b", "403B", "457b", "tsp", "retirement", "pension"]);
const PRETAX_HSA_SUBTYPES = new Set(["hsa"]);
/** Post-tax / already-visible — never folded into pre-tax (would double-count). */
const EXCLUDED_SUBTYPES = new Set(["ira", "roth", "roth 401k", "roth ira", "brokerage", "taxable", "529", "isa"]);

export type DetectionConfidence = "detected" | "none";

export interface RetirementInflowSignal {
  /** Plaid account subtype, lowercased (e.g. "401k", "hsa", "ira"). */
  subtype: string;
  /** Estimated monthly contribution inflow into that account, cents (≥ 0). */
  monthlyInflowCents: number;
}

export interface PretaxSuggestion {
  four01kCents: number;
  hsaCents: number;
  /** "detected" when at least one pre-tax inflow was found, else "none". */
  confidence: DetectionConfidence;
  /** Short human strings for the confirm prompt. */
  notes: string[];
}

/**
 * Pure: fold per-account monthly inflows into 401k / HSA buckets, skipping
 * post-tax account types. Match is never inferred here.
 */
export function detectPretaxFromInflows(signals: ReadonlyArray<RetirementInflowSignal>): PretaxSuggestion {
  let four01kCents = 0;
  let hsaCents = 0;
  const notes: string[] = [];

  for (const s of signals) {
    const sub = s.subtype.trim().toLowerCase();
    const amt = Math.max(0, Math.round(s.monthlyInflowCents));
    if (amt === 0) continue;
    if (EXCLUDED_SUBTYPES.has(sub)) continue;
    if (PRETAX_401K_SUBTYPES.has(sub)) {
      four01kCents += amt;
    } else if (PRETAX_HSA_SUBTYPES.has(sub)) {
      hsaCents += amt;
    }
    // Unknown subtypes are ignored — better to under-detect than mislabel.
  }

  const confidence: DetectionConfidence = four01kCents + hsaCents > 0 ? "detected" : "none";
  if (four01kCents > 0) notes.push("Detected from your retirement account contributions");
  if (hsaCents > 0) notes.push("Detected from your HSA contributions");
  if (confidence === "detected") notes.push("Add your employer match below — we can't detect that automatically");

  return { four01kCents, hsaCents, confidence, notes };
}

export interface PretaxAccountNudge {
  /** True when the household has at least one linked pre-tax account. */
  hasPretaxAccounts: boolean;
  /** Display names for the prompt, e.g. ["Fidelity 401(k)", "HealthEquity HSA"]. */
  accountLabels: string[];
}

/**
 * Server, works today: detect that the household has linked retirement/HSA
 * accounts so the UI can nudge "you've linked a 401(k) — add your contribution
 * to see your real rate." Presence only — no amounts (no balance history).
 */
export async function suggestPretaxAccounts(userId: string, env: CompoundEnv): Promise<PretaxAccountNudge> {
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT name, institution_name, subtype FROM accounts
       WHERE ${sc.whereClause} AND type = 'investment'
         AND (plaid_item_id IS NULL OR plaid_item_id NOT IN (
           SELECT id FROM plaid_items WHERE ${sc.whereClause} AND status = 'disconnected'))`,
    )
    .bind(...sc.binds, ...sc.binds)
    .all<{ name: string; institution_name: string | null; subtype: string | null }>();

  const labels: string[] = [];
  for (const r of results ?? []) {
    const sub = (r.subtype ?? "").trim().toLowerCase();
    if (PRETAX_401K_SUBTYPES.has(sub) || PRETAX_HSA_SUBTYPES.has(sub)) {
      labels.push(r.institution_name ? `${r.institution_name} ${r.name}` : r.name);
    }
  }

  return { hasPretaxAccounts: labels.length > 0, accountLabels: labels };
}
