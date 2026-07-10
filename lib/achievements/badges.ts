/**
 * Badge catalog — the definitions behind the `user_achievements` ledger
 * (migration 0129). Definitions live in CODE, not the DB: the catalog is
 * small, ships with the app, and copy tweaks must not need a migration.
 * The ledger stores only (user_id, badge_key, earned_at, meta).
 *
 * Design rules (from the 2026-07-09 engagement audit — keep these):
 *   • OUTCOME-aligned, never engagement-aligned: badges reward months under
 *     budget, goals finished, debts killed — never raw app-opens.
 *   • Tolerance-banded, never loss-framed: streak badges key off the BEST
 *     run ever achieved, so a badge once earned can never be "lost", and a
 *     missing data week/month pauses a run rather than zeroing it.
 *   • Private: badges are visible to the user (and household — both members
 *     may earn the same badge from shared data, like the health score).
 *     No leaderboards, no peer comparison.
 *
 * Adding a badge: add it here + teach lib/progress/index.ts to derive its
 * `earned` condition. NEVER remove or rename a key — earned ledger rows
 * reference it (an unknown key renders as a hidden/legacy badge).
 * Names deliberately reuse the Wrapped superlative vocabulary
 * (lib/reports/annual.ts) — one voice across celebration surfaces.
 */

export type BadgeCategory = "consistency" | "milestones" | "journey";

export interface BadgeDef {
  key: string;
  emoji: string;
  title: string;
  /** Present-tense earn condition — shown on locked badges too. */
  description: string;
  category: BadgeCategory;
}

export const BADGES: readonly BadgeDef[] = [
  // ── Journey ────────────────────────────────────────────────────────────
  {
    key: "foundation",
    emoji: "🏗️",
    title: "Foundation laid",
    description: "Finish setting up your first budget.",
    category: "journey",
  },
  {
    key: "one_year_in",
    emoji: "🕰️",
    title: "One year in",
    description: "A full year of showing up for your money.",
    category: "journey",
  },
  {
    key: "win_collector_10",
    emoji: "🧺",
    title: "Win collector",
    description: "Celebrate ten weekly wins.",
    category: "journey",
  },

  // ── Consistency (tolerance-banded streaks — best run ever) ────────────
  {
    key: "green_weeks_4",
    emoji: "📈",
    title: "A month in the green",
    description: "Hold a budget health score of 70+ four weeks running.",
    category: "consistency",
  },
  {
    key: "green_weeks_12",
    emoji: "🌲",
    title: "A quarter in the green",
    description: "Hold a budget health score of 70+ twelve weeks running.",
    category: "consistency",
  },
  {
    key: "under_budget_3",
    emoji: "🎯",
    title: "Three on target",
    description: "Close three months in a row under budget.",
    category: "consistency",
  },
  {
    key: "under_budget_6",
    emoji: "🛡️",
    title: "Six strong",
    description: "Close six months in a row under budget.",
    category: "consistency",
  },
  {
    key: "under_budget_12",
    emoji: "🏆",
    title: "A year on budget",
    description: "Close twelve months in a row under budget.",
    category: "consistency",
  },

  // ── Milestones ─────────────────────────────────────────────────────────
  {
    key: "goal_getter",
    emoji: "🎉",
    title: "Goal getter",
    description: "Complete a savings goal.",
    category: "milestones",
  },
  {
    key: "debt_slayer",
    emoji: "⚔️",
    title: "Debt slayer",
    description: "Pay a debt down to zero.",
    category: "milestones",
  },
  {
    key: "net_worth_10k",
    emoji: "💰",
    title: "First $10k",
    description: "Reach a net worth of $10,000.",
    category: "milestones",
  },
  {
    key: "net_worth_100k",
    emoji: "🗻",
    title: "Six figures",
    description: "Reach a net worth of $100,000.",
    category: "milestones",
  },
] as const;

export type BadgeKey = (typeof BADGES)[number]["key"];

export const BADGE_BY_KEY: ReadonlyMap<string, BadgeDef> = new Map(
  BADGES.map((b) => [b.key, b]),
);
