/**
 * FIRE plan settings (planning_settings, migration 0145) — read + upsert.
 *
 * One row per household under the goals shared-resource rule: reads via
 * sharedResourceWhere (any member sees the household row), and a member
 * edit UPDATEs the existing row rather than inserting a twin. REST-only
 * writes (the receipts rule — no Server-Action twin), so the SQL lives
 * here rather than lib/mutations/.
 *
 * The waterfall is the USER'S priority order — the DEFAULT_WATERFALL is a
 * commonly-used template the user accepts and can reorder/disable; the app
 * never prescribes it (informational-not-advice posture; contract:
 * specs/financial-planning.md §FIRE plan).
 */

import { z } from "zod";
import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, sharedResourceWhere } from "@/lib/household";

// ── Waterfall config (versioned JSON in waterfall_json) ─────────────────────

export const WATERFALL_STEP_KEYS = [
  "employer_match",
  "hsa",
  "roth_ira",
  "traditional_401k",
  "taxable",
] as const;
export type WaterfallStepKey = (typeof WATERFALL_STEP_KEYS)[number];

export const waterfallStepSchema = z.object({
  key:              z.enum(WATERFALL_STEP_KEYS),
  /** Display label — user-editable (e.g. "Backdoor Roth"). */
  label:            z.string().trim().min(1).max(60),
  enabled:          z.boolean(),
  /** 'max' = the IRS limit for the step's vehicle (lib/planning/limits);
   *  'custom' = customTargetCents; 'none' = tracked without a cap
   *  (employer match, taxable). */
  targetMode:       z.enum(["max", "custom", "none"]),
  customTargetCents: z.number().int().positive().max(10_000_000_00).nullish(),
  /** The user's own YTD figure — ALWAYS wins over any derived estimate
   *  (backdoor Roth contributions are undetectable from transaction data;
   *  manual entry is the primary path, estimates are the convenience). */
  manualYtdCents:   z.number().int().min(0).max(10_000_000_00).nullish(),
  /** HSA step only: which limit applies. */
  hsaCoverage:      z.enum(["self", "family"]).nullish(),
});
export type WaterfallStep = z.infer<typeof waterfallStepSchema>;

export const waterfallConfigSchema = z.object({
  schemaVersion: z.literal(1),
  steps:         z.array(waterfallStepSchema).max(10),
});
export type WaterfallConfig = z.infer<typeof waterfallConfigSchema>;

/** Suggested starting order (a common personal-finance template). The UI
 *  presents this as editable — reorder, disable, relabel. */
export const DEFAULT_WATERFALL: WaterfallConfig = {
  schemaVersion: 1,
  steps: [
    { key: "employer_match",   label: "Full employer match", enabled: true, targetMode: "none" },
    { key: "hsa",              label: "Max the HSA",         enabled: true, targetMode: "max", hsaCoverage: "family" },
    { key: "roth_ira",         label: "Roth IRA",            enabled: true, targetMode: "max" },
    { key: "traditional_401k", label: "Max the 401(k)",      enabled: true, targetMode: "max" },
    { key: "taxable",          label: "Taxable brokerage",   enabled: true, targetMode: "none" },
  ],
};

// ── Settings row ────────────────────────────────────────────────────────────

export interface PlanningSettingsRow {
  id:                       string;
  user_id:                  string;
  household_id:             string | null;
  fire_target_cents:        number | null;
  target_age:               number | null;
  expected_real_return_bps: number;
  swr_bps:                  number;
  waterfall_json:           string | null;
}

export interface PlanningSettings {
  /** Row id when persisted; null = defaults, nothing saved yet. */
  id:                    string | null;
  fireTargetCents:       number | null;   // null = derived (spend × 25 via SWR)
  targetAge:             number | null;
  expectedRealReturnBps: number;
  swrBps:                number;
  waterfall:             WaterfallConfig;
}

export const PLANNING_DEFAULTS = {
  expectedRealReturnBps: 500,
  swrBps:                400,
} as const;

function parseWaterfall(json: string | null): WaterfallConfig {
  if (!json) return DEFAULT_WATERFALL;
  try {
    const parsed = waterfallConfigSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : DEFAULT_WATERFALL;
  } catch {
    return DEFAULT_WATERFALL;
  }
}

export async function getPlanningSettings(
  userId: string,
  env:    CompoundEnv,
): Promise<PlanningSettings> {
  const scope = await getHouseholdReadScope(userId, env);
  const where = sharedResourceWhere(scope.householdId, userId);
  const row = await env.DB_CORE
    .prepare(`SELECT * FROM planning_settings WHERE ${where.sql} LIMIT 1`)
    .bind(...where.binds)
    .first<PlanningSettingsRow>();

  if (!row) {
    return {
      id: null,
      fireTargetCents: null,
      targetAge: null,
      expectedRealReturnBps: PLANNING_DEFAULTS.expectedRealReturnBps,
      swrBps: PLANNING_DEFAULTS.swrBps,
      waterfall: DEFAULT_WATERFALL,
    };
  }
  return {
    id:                    row.id,
    fireTargetCents:       row.fire_target_cents,
    targetAge:             row.target_age,
    expectedRealReturnBps: row.expected_real_return_bps,
    swrBps:                row.swr_bps,
    waterfall:             parseWaterfall(row.waterfall_json),
  };
}

export interface PlanningSettingsPatch {
  fireTargetCents?:       number | null;
  targetAge?:             number | null;
  expectedRealReturnBps?: number;
  swrBps?:                number;
  waterfall?:             WaterfallConfig;
}

/** Upsert against the household's single row (member edits converge on it). */
export async function upsertPlanningSettings(
  userId: string,
  env:    CompoundEnv,
  patch:  PlanningSettingsPatch,
): Promise<void> {
  const scope = await getHouseholdReadScope(userId, env);
  const where = sharedResourceWhere(scope.householdId, userId);
  const existing = await env.DB_CORE
    .prepare(`SELECT id FROM planning_settings WHERE ${where.sql} LIMIT 1`)
    .bind(...where.binds)
    .first<{ id: string }>();

  if (!existing) {
    await env.DB_CORE
      .prepare(
        `INSERT INTO planning_settings
           (id, user_id, household_id, fire_target_cents, target_age,
            expected_real_return_bps, swr_bps, waterfall_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(), userId, scope.householdId,
        patch.fireTargetCents ?? null,
        patch.targetAge ?? null,
        patch.expectedRealReturnBps ?? PLANNING_DEFAULTS.expectedRealReturnBps,
        patch.swrBps ?? PLANNING_DEFAULTS.swrBps,
        patch.waterfall ? JSON.stringify(patch.waterfall) : null,
      )
      .run();
    return;
  }

  const sets:  string[] = [];
  const binds: (string | number | null)[] = [];
  if (patch.fireTargetCents !== undefined)       { sets.push("fire_target_cents = ?");        binds.push(patch.fireTargetCents); }
  if (patch.targetAge !== undefined)             { sets.push("target_age = ?");               binds.push(patch.targetAge); }
  if (patch.expectedRealReturnBps !== undefined) { sets.push("expected_real_return_bps = ?"); binds.push(patch.expectedRealReturnBps); }
  if (patch.swrBps !== undefined)                { sets.push("swr_bps = ?");                  binds.push(patch.swrBps); }
  if (patch.waterfall !== undefined)             { sets.push("waterfall_json = ?");           binds.push(JSON.stringify(patch.waterfall)); }
  if (!sets.length) return;
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  await env.DB_CORE
    .prepare(`UPDATE planning_settings SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...binds, existing.id)
    .run();
}

/** Household birth years (for age math + catch-up footnotes). */
export async function getHouseholdBirthYears(
  userId: string,
  env:    CompoundEnv,
): Promise<number[]> {
  const scope = await getHouseholdReadScope(userId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(`SELECT birth_year FROM profiles WHERE id IN (${ph}) AND birth_year IS NOT NULL`)
    .bind(...scope.userIds)
    .all<{ birth_year: number }>();
  return (results ?? []).map((r) => r.birth_year);
}

/** The caller's own birth year (the editable field on /app/plan). */
export async function setBirthYear(
  userId: string,
  env:    CompoundEnv,
  birthYear: number | null,
): Promise<void> {
  // Not a KV-profile-cache column (see migration 0145) — no invalidation.
  await env.DB_CORE
    .prepare(`UPDATE profiles SET birth_year = ? WHERE id = ?`)
    .bind(birthYear, userId)
    .run();
}
