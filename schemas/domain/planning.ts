/**
 * FIRE plan input schemas (planning_settings, migration 0145).
 * Contract: specs/financial-planning.md §FIRE plan.
 */

import { z } from "zod";
import { waterfallConfigSchema } from "@/lib/planning/settings";

/** PUT /api/planning/settings — every field optional (patch semantics);
 *  explicit null clears a nullable column. birthYear rides along but writes
 *  profiles.birth_year (the caller's own profile, never a partner's). */
export const planningSettingsPutSchema = z.object({
  fireTargetCents:       z.number().int().positive().max(100_000_000_00).nullable().optional(),
  targetAge:             z.number().int().min(25).max(100).nullable().optional(),
  expectedRealReturnBps: z.number().int().min(0).max(1500).optional(),
  swrBps:                z.number().int().min(200).max(600).optional(),
  waterfall:             waterfallConfigSchema.optional(),
  birthYear:             z.number().int().min(1900).max(2100).nullable().optional(),
});

export type PlanningSettingsPutInput = z.infer<typeof planningSettingsPutSchema>;
