/**
 * Questions, method copy, and pure scoring for the consumer budget-method
 * quiz (/tools/budget-method-quiz). Adapted from the coach toolkit's
 * Budget-Method Fit Quiz (app/(main)/coaches/toolkit/kit/page.tsx) with the
 * copy rewritten consumer-first: second person, about the reader's own money.
 *
 * Everything here is static data + pure functions — no imports, no side
 * effects, nothing captured or stored. The quiz runs entirely client-side.
 *
 * Method names/slugs mirror the client-facing names in
 * lib/budget-methods/types.ts and the /budgeting-methods landing pages —
 * methodology-neutral, no trademarked method names.
 */

export type QuizMethod =
  | "envelope"
  | "zero_based"
  | "fifty_thirty_twenty"
  | "pay_yourself_first";

export interface QuizOption {
  label: string;
  method: QuizMethod;
}

export interface QuizQuestion {
  question: string;
  /** Option order is hand-varied per question so no column is "always the same method". */
  options: QuizOption[];
}

export interface QuizMethodInfo {
  /** Client-facing display name (matches BUDGET_METHOD_INFO / METHOD_PAGES). */
  name: string;
  /** Path segment under /budgeting-methods. */
  slug: string;
  /** One-paragraph, second-person result description. */
  summary: string;
  /** The single next step a new adopter should take this week. */
  bestFirstMove: string;
}

export const QUIZ_METHOD_INFO: Record<QuizMethod, QuizMethodInfo> = {
  envelope: {
    name: "Envelope Budgeting",
    slug: "envelope",
    summary:
      "You spend best with hard, visible limits. With envelope budgeting you fund a set of named envelopes at the start of each month — groceries, gas, eating out — and spend each one down. When an envelope is empty, that category is done until next month. Nothing curbs overspending like watching the balance fall in real time, and leftover money carries forward instead of vanishing.",
    bestFirstMove:
      "Don't envelope everything. Pick the 4–6 categories where money actually leaks and fund only those — add more later if you want them.",
  },
  zero_based: {
    name: "Zero-Based Budgeting",
    slug: "zero-based",
    summary:
      "You want full control, and you'll do the detail work to get it. Zero-based budgeting gives every dollar of income a job — bills, spending, saving, debt — until income minus assignments equals exactly zero. Nothing is vague, nothing hides in \"miscellaneous,\" and it's the most precise tool there is for digging out of debt on purpose.",
    bestFirstMove:
      "List your fixed bills first, then assign what's left in order of priority until you hit zero. The first month is the hardest — it gets faster.",
  },
  fifty_thirty_twenty: {
    name: "50/30/20 Budget",
    slug: "50-30-20",
    summary:
      "You need guardrails, not line items. The 50/30/20 budget sorts your take-home pay into just three buckets — about 50% to needs, 30% to wants, and 20% to saving and extra debt payments. There are no category spreadsheets to maintain and no weekly homework, which is exactly why it's the plan people actually keep.",
    bestFirstMove:
      "Sort last month's spending into just the three buckets — needs, wants, savings — and see how far your real numbers sit from 50/30/20.",
  },
  pay_yourself_first: {
    name: "Pay Yourself First",
    slug: "pay-yourself-first",
    summary:
      "You'd rather automate than track. Pay yourself first flips the usual order: your savings transfer happens automatically on payday, before you can spend a cent of it, and everything left over is yours to spend guilt-free — no categories, no tracking, no end-of-month tally. Saving stops depending on willpower because it stops being a decision.",
    bestFirstMove:
      "Set up the automatic transfer this week, even if it's small. You can raise the amount later — the automation is the win.",
  },
};

/**
 * Tie-break order, simplest first — matches the toolkit quiz's scoring-key
 * advice ("start with the simpler of the two; you can always add structure
 * later, taking it away feels like failure") and the /budgeting-methods hub's
 * own labeling (Pay Yourself First = "Simplest").
 */
export const SIMPLICITY_ORDER: QuizMethod[] = [
  "pay_yourself_first",
  "fifty_thirty_twenty",
  "envelope",
  "zero_based",
];

export const QUIZ_QUESTIONS: QuizQuestion[] = [
  {
    question: "When money leaves your account, which feels most true?",
    options: [
      { label: "I need to physically SEE what's left or I overspend.", method: "envelope" },
      { label: "I want every dollar to have a written job before the month starts.", method: "zero_based" },
      { label: "I just want simple guardrails, not line items.", method: "fifty_thirty_twenty" },
      { label: "As long as savings happens first, I don't want to track the rest.", method: "pay_yourself_first" },
    ],
  },
  {
    question: "How do you feel about detailed tracking?",
    options: [
      { label: "I actually like it — give me the spreadsheet.", method: "zero_based" },
      { label: "I'd rather automate everything and check in monthly.", method: "pay_yourself_first" },
      { label: "Fine, if it's tangible — cash in hand beats numbers on a screen.", method: "envelope" },
      { label: "I'll abandon anything that takes more than 10 minutes a week.", method: "fifty_thirty_twenty" },
    ],
  },
  {
    question: "Your income is best described as…",
    options: [
      { label: "Regular, and I want a set-and-forget split.", method: "fifty_thirty_twenty" },
      { label: "Regular, and I mostly spend on everyday variable stuff.", method: "envelope" },
      { label: "Regular, with room to save before anything else.", method: "pay_yourself_first" },
      { label: "Regular or irregular — either way I want full control of it.", method: "zero_based" },
    ],
  },
  {
    question: "What's broken your budgets before?",
    options: [
      { label: "Saving whatever was \"left over\" — nothing ever was.", method: "pay_yourself_first" },
      { label: "Too many categories — I quit from the paperwork.", method: "fifty_thirty_twenty" },
      { label: "Vague categories — \"miscellaneous\" ate everything.", method: "zero_based" },
      { label: "Swiping the card without feeling it.", method: "envelope" },
    ],
  },
  {
    question: "Which sentence sounds most like you?",
    options: [
      { label: "\"When the envelope is empty, I stop.\"", method: "envelope" },
      { label: "\"Pay the future me first.\"", method: "pay_yourself_first" },
      { label: "\"I want to know where every dollar went.\"", method: "zero_based" },
      { label: "\"Just tell me the rule of thumb.\"", method: "fifty_thirty_twenty" },
    ],
  },
  {
    question: "How much time will you realistically give your budget each week?",
    options: [
      { label: "10 minutes, tops.", method: "fifty_thirty_twenty" },
      { label: "30+ minutes — I'll do the detail if it gets results.", method: "zero_based" },
      { label: "Almost none — automation or bust.", method: "pay_yourself_first" },
      { label: "A weekly cash-and-reset ritual works for me.", method: "envelope" },
    ],
  },
  {
    question: "What's your biggest money goal right now?",
    options: [
      { label: "Dig out of debt with a precise plan.", method: "zero_based" },
      { label: "Stop overspending on day-to-day categories.", method: "envelope" },
      { label: "Get stable without overhauling my life.", method: "fifty_thirty_twenty" },
      { label: "Build savings and investments consistently.", method: "pay_yourself_first" },
    ],
  },
  {
    question: "When you get an unexpected $500, what actually happens?",
    options: [
      { label: "It should go straight to savings before I see it.", method: "pay_yourself_first" },
      { label: "Some gets spent, some saved — no system to it.", method: "fifty_thirty_twenty" },
      { label: "It disappears into daily spending within two weeks.", method: "envelope" },
      { label: "I'd feel better assigning it on paper immediately.", method: "zero_based" },
    ],
  },
];

export interface QuizResult {
  method: QuizMethod;
  counts: Record<QuizMethod, number>;
  /**
   * True when the top score was shared — the winner was chosen by
   * SIMPLICITY_ORDER and the UI should say so ("it was close").
   */
  isTie: boolean;
  /** The strongest non-winning method (null when the winner swept every answer). */
  runnerUp: QuizMethod | null;
}

/**
 * Tally answered methods. Highest count wins; ties resolve to the simpler
 * method per SIMPLICITY_ORDER. `answers` shorter than the full quiz is
 * tolerated (unanswered questions just don't count) so callers can score
 * defensively, but the UI only scores complete quizzes.
 */
export function scoreQuiz(answers: QuizMethod[]): QuizResult {
  const counts: Record<QuizMethod, number> = {
    envelope: 0,
    zero_based: 0,
    fifty_thirty_twenty: 0,
    pay_yourself_first: 0,
  };
  for (const a of answers) counts[a]++;

  // Stable ranking: count desc, then simplicity order.
  const ranked = [...SIMPLICITY_ORDER].sort((a, b) => counts[b] - counts[a]);
  const method = ranked[0]!;
  const second = ranked[1]!;

  return {
    method,
    counts,
    isTie: counts[second] === counts[method],
    runnerUp: counts[second] > 0 ? second : null,
  };
}
