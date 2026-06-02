import { z } from "zod";

export const GOAL_TYPES = ["savings", "emergency_fund", "sinking_fund", "debt_payoff"] as const;

export const goalCreateSchema = z.object({
  title:           z.string().trim().min(1).max(100),
  type:            z.enum(GOAL_TYPES).default("savings"),
  emoji:           z.string().trim().max(8).optional().nullable(),
  targetAmount:    z.number().int().min(1).max(1_000_000_00_00), // cents, $10M cap
  targetDate:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  color:           z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#10B981"),
  isFamilyVisible: z.boolean().default(false),
  // Optional linked account. When set, progress is measured as the balance
  // delta from the snapshot taken at goal creation, so transfers into the
  // account auto-update the goal without manual contributions.
  accountId:       z.string().uuid().optional().nullable(),
});

export const goalPatchSchema = goalCreateSchema.partial();

export const contributionSchema = z.object({
  amount: z.number().int().min(-1_000_000_00).max(1_000_000_00), // negative = withdrawal
  note:   z.string().trim().max(200).optional().nullable(),
});

export type GoalCreate     = z.infer<typeof goalCreateSchema>;
export type GoalPatch      = z.infer<typeof goalPatchSchema>;
export type Contribution   = z.infer<typeof contributionSchema>;
