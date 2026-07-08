/**
 * Comparison-page content (growth plan WS-3). One entry per competitor,
 * rendered by app/(main)/compare/[competitor]/page.tsx.
 *
 * HONESTY RULES (these pages only work if they stay trustworthy):
 *  - Every Compound claim must be true of the SHIPPED product (source:
 *    docs/competitive-matrix.md, which was inventoried from the codebase).
 *  - Competitor claims are hedged ("as of mid-2026") and each page carries a
 *    pricing-accuracy + trademark disclaimer.
 *  - Each page names a real reason to choose the competitor ("Choose X if…")
 *    — a comparison with no concessions reads as an ad and converts worse.
 *  - Our prices import from pricing-constants (single source of truth).
 */

import {
  PRICE_MONTHLY_USD,
  PRICE_ANNUAL_USD,
} from "@/app/(main)/_home/pricing-constants";

export interface FeatureRow {
  feature: string;
  compound: string;
  them: string;
}

export interface ProseSection {
  heading: string;
  paragraphs: string[];
}

export interface FaqItem {
  q: string;
  a: string;
}

export interface Comparison {
  slug: string;
  /** Competitor display name. */
  name: string;
  metaTitle: string;
  metaDescription: string;
  heroEyebrow: string;
  heroHeadline: string;
  heroSubtitle: string;
  /** Honest one-paragraph verdict shown in the TL;DR box. */
  verdict: string;
  /** Name of the competitor column in the table. */
  themLabel: string;
  rows: FeatureRow[];
  sections: ProseSection[];
  /** The concession — real reasons the competitor wins. */
  chooseThem: string[];
  faq: FaqItem[];
  /** Trademark + pricing footnote. */
  disclaimer: string;
}

const OUR_PRICE = `$${PRICE_MONTHLY_USD}/mo or $${PRICE_ANNUAL_USD}/yr`;

/** Rows every page shares for the Compound column, phrased once. */
const COMPOUND = {
  sync:     "Plaid bank sync with webhook-driven updates and connection-health alerts",
  budget:   "Envelope budgeting with rollover — plus a choice of methods (zero-based, 50/30/20, envelope, pay-yourself-first, or a coach's custom plan)",
  ai:       "AI categorization layered under your own rules, plus spending-anomaly alerts and semantic transaction search",
  subs:     "Automatic subscription detection with a dedicated review screen",
  bills:    "Bill reminders a few days before each recurring charge",
  networth: "Net worth with manual property/vehicle assets, milestones, and investment holdings",
  goals:    "Goals with round-up contributions, debt payoff planning (snowball/avalanche), and interest-paid tracking",
  household:"One subscription covers your household — partner included, shared budget",
  coach:    "Optional human financial coach: directory, in-app messaging, and coach-guided budgets",
  imports:  "CSV, QFX, and OFX import — bring your history with you",
  price:    `${OUR_PRICE} (Base)`,
  trial:    "14 days free — no card required",
};

export const COMPARISONS: Record<string, Comparison> = {
  ynab: {
    slug: "ynab",
    name: "YNAB",
    metaTitle: "Compound vs YNAB — Honest Comparison",
    metaDescription:
      "YNAB vs Compound, feature by feature: envelope budgeting, AI categorization, price, and the human-coach layer YNAB doesn't have. Honest verdict inside.",
    heroEyebrow: "Compound vs YNAB",
    heroHeadline: "YNAB's Budgeting Engine, Without the Homework",
    heroSubtitle:
      "YNAB earned its cult following. Here's a feature-by-feature look at where Compound matches it, where we go further, and where YNAB is still the right pick.",
    verdict:
      "If you already love the strict YNAB method and its community, YNAB remains excellent. Choose Compound if you want the same envelope-with-rollover engine with less manual upkeep — AI categorization instead of hand-sorting, automatic subscription detection, a lower price — and the option of a real human coach when you want accountability.",
    themLabel: "YNAB",
    rows: [
      { feature: "Bank sync", compound: COMPOUND.sync, them: "Bank sync via multiple aggregators" },
      { feature: "Budgeting method", compound: COMPOUND.budget, them: "One method: strict zero-based envelopes (its superpower and its learning curve)" },
      { feature: "Transaction categorization", compound: COMPOUND.ai, them: "Payee-based rules — largely manual upkeep" },
      { feature: "Subscription detection", compound: COMPOUND.subs, them: "No dedicated subscription surface" },
      { feature: "Net worth & investments", compound: COMPOUND.networth, them: "Tracking-oriented; lighter net-worth surface" },
      { feature: "Debt payoff", compound: COMPOUND.goals, them: "Loan planner" },
      { feature: "Household", compound: COMPOUND.household, them: "YNAB Together — comparable household sharing" },
      { feature: "Human coach option", compound: COMPOUND.coach, them: "None — method support comes from community + education content" },
      { feature: "Import your history", compound: COMPOUND.imports, them: "CSV/QFX/OFX import" },
      { feature: "Price", compound: COMPOUND.price, them: "About $14.99/mo or $109/yr (mid-2026)" },
      { feature: "Free trial", compound: COMPOUND.trial, them: "34 days (card details vary)" },
    ],
    sections: [
      {
        heading: "The same envelope engine — with the tedium automated",
        paragraphs: [
          "Compound's budget is envelope-based with rollover, budgeted against expected income, with overspend covers between categories — functionally the YNAB engine. The difference is upkeep: YNAB's method depends on you categorizing and reconciling regularly, which is exactly where most people quit. Compound layers AI categorization under your own rules, detects subscriptions automatically, and flags spending anomalies, so the budget stays truthful even in a busy week.",
          "And if strict zero-based budgeting is precisely what you want, Compound has it — zero-based is one of five first-class budget methods, so you can run YNAB-style budgeting here and switch methods later without starting over.",
        ],
      },
      {
        heading: "The thing YNAB can't sell you: a person",
        paragraphs: [
          "YNAB's answer to \"I'm stuck\" is education content and a great community. Compound's answer can be a human: a vetted coach directory, in-app messaging, and coaches who can see your real numbers (read-only, fully logged) and guide your budget directly. You don't need a coach to use Compound — but when a budget problem is really a behavior problem, the option matters.",
        ],
      },
    ],
    chooseThem: [
      "You're committed to the strict YNAB methodology and want the ecosystem built around exactly that — workshops, community, and a decade of method content.",
      "You want the longest possible trial before paying (YNAB's trial runs 34 days).",
    ],
    faq: [
      {
        q: "Can Compound do zero-based budgeting like YNAB?",
        a: "Yes. Zero-based is a first-class budget method in Compound — give every dollar a job, allocate to zero, and track category by category. You can also switch to envelope, 50/30/20, or pay-yourself-first later without losing your history.",
      },
      {
        q: "Can I import my YNAB data into Compound?",
        a: "Yes — export your register from YNAB as CSV and import it in Compound (Transactions → Import). QFX and OFX files from your bank work too, so your history and net-worth baseline come with you.",
      },
      {
        q: "Is Compound cheaper than YNAB?",
        a: `Compound Base is $${PRICE_MONTHLY_USD}/mo or $${PRICE_ANNUAL_USD}/yr. As of mid-2026 YNAB lists around $14.99/mo or $109/yr — check their site for current pricing. Both cover your whole household on one subscription.`,
      },
      {
        q: "Does Compound have YNAB's rollover behavior?",
        a: "Yes — category envelopes roll over month to month (including negative balances on the envelope method), and you can cover overspending from another category, YNAB-style.",
      },
    ],
    disclaimer:
      "YNAB is a trademark of You Need A Budget LLC. Make It Compound is not affiliated with or endorsed by YNAB. Competitor details and prices reflect public information as of July 2026 and may have changed — always check ynab.com for current pricing.",
  },

  monarch: {
    slug: "monarch",
    name: "Monarch Money",
    metaTitle: "Compound vs Monarch Money (2026)",
    metaDescription:
      "Monarch Money vs Compound: budgeting depth, AI features, price, household sharing, and the coach layer Monarch doesn't have. Honest verdict inside.",
    heroEyebrow: "Compound vs Monarch",
    heroHeadline: "A Tracker Shows You the Past. A Plan Changes the Future.",
    heroSubtitle:
      "Monarch is the polished favorite for tracking money. Compound is built for changing it — real budget methods, AI that does the tedious parts, and a human coach when you want one.",
    verdict:
      "Monarch is a beautiful place to watch your money. Compound gives the watching teeth: first-class budget methods with rollover envelopes, AI categorization and anomaly alerts, and an optional human coach — at a lower monthly price. Choose Monarch if maximum account coverage through multiple aggregators is your top priority.",
    themLabel: "Monarch",
    rows: [
      { feature: "Bank sync", compound: COMPOUND.sync, them: "Multiple aggregators (Plaid, MX, Finicity) — the widest connection coverage" },
      { feature: "Budgeting method", compound: COMPOUND.budget, them: "Flexible category budgets — lighter than a full method" },
      { feature: "Transaction categorization", compound: COMPOUND.ai, them: "Rules with some ML assistance" },
      { feature: "Subscription detection", compound: COMPOUND.subs, them: "Recurring-transaction detection" },
      { feature: "Net worth & investments", compound: COMPOUND.networth, them: "Strong net-worth surface incl. automatic home values via Zillow" },
      { feature: "Debt payoff", compound: COMPOUND.goals, them: "Debt accounts tracked; no dedicated payoff planner" },
      { feature: "Household", compound: COMPOUND.household, them: "Household sharing included" },
      { feature: "Human coach option", compound: COMPOUND.coach, them: "None for consumers (a separate advisor product exists)" },
      { feature: "Import your history", compound: COMPOUND.imports, them: "CSV import (incl. Mint)" },
      { feature: "Price", compound: COMPOUND.price, them: "About $14.99/mo or $99.99/yr (mid-2026)" },
      { feature: "Free trial", compound: COMPOUND.trial, them: "About 7 days" },
    ],
    sections: [
      {
        heading: "Tracking is table stakes — the budget is the product",
        paragraphs: [
          "Both apps sync your accounts, show your net worth, and catch your subscriptions. The divergence is what happens next. Monarch's budgeting is a flexible category layer on top of tracking. Compound treats the budget method itself as the product: zero-based, envelope with rollover, 50/30/20, pay-yourself-first, or a custom plan your coach designs — each with its own dashboard, its own math, and AI summaries written in that method's language.",
        ],
      },
      {
        heading: "The coach layer",
        paragraphs: [
          "Compound doubles as the platform real financial coaches run their practice on — which means as a member you get a vetted coach directory, in-app messaging, and the option of a coach who sees your actual numbers (read-only, every access logged) instead of a screenshot you paste into a text. Monarch offers nothing comparable on the consumer side.",
        ],
      },
    ],
    chooseThem: [
      "Your banks connect poorly through Plaid — Monarch's multi-aggregator setup (MX, Finicity) has the widest coverage in the category.",
      "Automatic home-value estimates matter to you today: Monarch pipes in Zillow values; Compound tracks property at your manual valuation (automatic valuation is rolling out on the Plus tier).",
    ],
    faq: [
      {
        q: "Is Compound cheaper than Monarch?",
        a: `Monthly, yes: Compound Base is $${PRICE_MONTHLY_USD}/mo vs Monarch's ~$14.99/mo as of mid-2026. Annually they're close ($${PRICE_ANNUAL_USD} vs ~$99.99). The bigger difference is what you get: budget methods, AI categorization, and the coach layer.`,
      },
      {
        q: "Can I move from Monarch (or Mint) to Compound?",
        a: "Yes — export your transactions as CSV and import them in Compound (Transactions → Import); QFX/OFX bank files work too. Accounts, history, and net-worth baseline carry over.",
      },
      {
        q: "Does Compound track investments and property like Monarch?",
        a: "Yes — investment accounts sync with holdings and projections, and property/vehicle assets count toward net worth. Monarch's edge is automatic Zillow home values; in Compound you set the property value yourself (automatic valuation is rolling out on Plus).",
      },
      {
        q: "Do both cover my partner?",
        a: "Yes — both include household sharing. In Compound one subscription covers the household with a genuinely shared budget: same categories, same envelopes, both partners' spending in one plan.",
      },
    ],
    disclaimer:
      "Monarch Money is a trademark of Monarch Money, Inc. Make It Compound is not affiliated with or endorsed by Monarch. Competitor details and prices reflect public information as of July 2026 and may have changed — always check monarchmoney.com for current pricing.",
  },

  mint: {
    slug: "mint",
    name: "Mint",
    metaTitle: "The Best Mint Alternative in 2026",
    metaDescription:
      "Mint shut down — here's what its refugees actually need: Mint history import (CSV), bank sync, budgets that do more than track the past, and subscription alerts.",
    heroEyebrow: "Life after Mint",
    heroHeadline: "Mint Is Gone. Your Money Still Needs a Home.",
    heroSubtitle:
      "Intuit shut Mint down and pointed everyone at Credit Karma. If what you wanted was a real budget — not just credit offers — here's what moving to Compound looks like, history and all.",
    verdict:
      "Mint was a free tracker paid for with ads and offers. Compound is the opposite trade: a paid app with no ads, no selling your attention, and a budget that actually pushes back — envelopes with rollover, AI categorization, subscription detection, and an optional human coach. Bring your Mint CSV export and your history comes with you.",
    themLabel: "Mint (2006–2024)",
    rows: [
      { feature: "Status", compound: "Actively developed", them: "Shut down by Intuit in 2024; users pointed to Credit Karma" },
      { feature: "Bank sync", compound: COMPOUND.sync, them: "Bank sync (while it lived)" },
      { feature: "Budgeting", compound: COMPOUND.budget, them: "Category budgets that mostly watched the past" },
      { feature: "Subscription detection", compound: COMPOUND.subs, them: "Basic recurring detection" },
      { feature: "Bill reminders", compound: COMPOUND.bills, them: "Bill reminders" },
      { feature: "Net worth", compound: COMPOUND.networth, them: "Net worth tracking" },
      { feature: "Business model", compound: "You pay; nobody else does. No ads, no credit-card offers, no selling your data", them: "Free — monetized with ads and financial-product offers" },
      { feature: "Human coach option", compound: COMPOUND.coach, them: "None" },
      { feature: "Your Mint history", compound: "Import your Mint CSV export — transactions and history carry over", them: "—" },
      { feature: "Price", compound: COMPOUND.price, them: "Free (ad-supported)" },
      { feature: "Free trial", compound: COMPOUND.trial, them: "—" },
    ],
    sections: [
      {
        heading: "What Mint's shutdown actually taught us",
        paragraphs: [
          "Free money apps aren't free — Mint was an ad and offers business, and when that stopped penciling out, a decade of users lost their tool overnight. Compound's model is deliberately boring: members pay a subscription, so the product's only job is being worth it. No ads, no \"pre-qualified offers,\" no incentive to sell your attention or your data.",
        ],
      },
      {
        heading: "Moving in: your history comes with you",
        paragraphs: [
          "If you saved a Mint export (or can still pull one from Credit Karma's Mint archive), Compound imports the CSV directly — transactions, categories, history. QFX/OFX files from your banks work too. Connect your accounts with Plaid for go-forward sync, import the past, and your net-worth timeline doesn't restart at zero.",
          "From there you get what Mint never really had: a budget with teeth. Envelopes that roll over, a choice of real budgeting methods, AI that keeps categories honest, alerts before a category blows past its limit — and a human coach if you want one.",
        ],
      },
    ],
    chooseThem: [
      "If you only want free credit-score monitoring and card recommendations, Credit Karma (Mint's designated successor) does that — it just isn't a budgeting app.",
    ],
    faq: [
      {
        q: "Can I import my old Mint data into Compound?",
        a: "Yes. Import your Mint CSV export in Compound (Transactions → Import) and your transaction history carries over. QFX and OFX files from banks work too.",
      },
      {
        q: "Why isn't Compound free like Mint was?",
        a: `Mint was free because ads and financial-product offers paid for it — and when that business faded, Mint disappeared. Compound charges $${PRICE_MONTHLY_USD}/mo (or $${PRICE_ANNUAL_USD}/yr) so the only customer is you: no ads, no offers, no data resale, and no shutdown-by-pivot risk.`,
      },
      {
        q: "Does Compound have Mint's features?",
        a: "The ones people actually used — bank sync, budgets, bill reminders, subscription detection, net worth — plus what Mint lacked: rollover envelopes, real budget methods, AI categorization, anomaly alerts, and an optional human coach.",
      },
    ],
    disclaimer:
      "Mint and Credit Karma are trademarks of Intuit Inc. Make It Compound is not affiliated with or endorsed by Intuit. Details reflect public information as of July 2026.",
  },

  everydollar: {
    slug: "everydollar",
    name: "EveryDollar",
    metaTitle: "Compound vs EveryDollar (2026)",
    metaDescription:
      "EveryDollar vs Make It Compound: zero-based budgeting, bank sync, AI categorization, six budget methods, and a human coach EveryDollar doesn't offer.",
    heroEyebrow: "Compound vs EveryDollar",
    heroHeadline: "The Same Zero-Based Idea, Without the Free Tier's Paywall",
    heroSubtitle:
      "EveryDollar popularized zero-based budgeting for millions of Ramsey fans. Here's where Compound matches it, where bank sync and AI take the manual work off your plate, and where EveryDollar's free tier is still the right call.",
    verdict:
      "If you want Dave Ramsey's exact zero-based method, don't mind manual entry (or paying for Premium to sync your bank), and value Ramsey's Baby Steps framework, EveryDollar delivers it well. Choose Compound if you want that same zero-based option with bank sync included at every price point, five other budget methods to choose from, AI categorization, and a real 1:1 human financial coach — not a Premium group call.",
    themLabel: "EveryDollar",
    rows: [
      { feature: "Bank sync", compound: COMPOUND.sync, them: "Premium only ($17.99/mo or $79.99/yr) — the free tier is 100% manual transaction entry" },
      { feature: "Budgeting method", compound: COMPOUND.budget, them: "One method: strict zero-based, \"give every dollar a job\" — no alternative if it isn't the right fit" },
      { feature: "Transaction categorization", compound: COMPOUND.ai, them: "Manual — no AI or ML-assisted categorization" },
      { feature: "Subscription detection", compound: COMPOUND.subs, them: "No dedicated subscription-detection surface" },
      { feature: "Net worth & investments", compound: COMPOUND.networth, them: "None — EveryDollar is budgeting only, with no net-worth or investment tracking" },
      { feature: "Debt payoff", compound: COMPOUND.goals, them: "Debt snowball tracker tied to Ramsey's Baby Steps framework — smallest-to-largest only, no avalanche option" },
      { feature: "Household", compound: COMPOUND.household, them: "Spouse-only budget sharing (one shared budget per Household) — no support for sharing beyond a spouse" },
      { feature: "Human coach option", compound: COMPOUND.coach, them: "Live group coaching calls with Ramsey coaches (a Premium perk) — one-to-many, not a 1:1 client-coach platform" },
      { feature: "Import your history", compound: COMPOUND.imports, them: "No import — EveryDollar doesn't accept CSV, QFX, or OFX bank-statement files" },
      { feature: "Price", compound: COMPOUND.price, them: "Free (manual) or Premium at $17.99/mo / $79.99/yr, 14-day trial" },
      { feature: "Free trial", compound: COMPOUND.trial, them: "14 days on Premium — the free tier has no time limit at all" },
    ],
    sections: [
      {
        heading: "The same zero-based idea — minus the free tier's paywall on bank sync",
        paragraphs: [
          "Zero-based is one of Compound's first-class budget methods too — give every dollar a job, allocate to zero, track category by category, the same math EveryDollar built its whole product around. The difference is what it costs to get there: EveryDollar's free tier is manual-entry only, and bank sync is a Premium add-on. Compound includes Plaid bank sync at every price point, plus AI categorization layered under your own rules, so the budget stays current without hand-entering every transaction.",
          "And if zero-based isn't the fit for everyone in your household, Compound doesn't force the choice: envelope with rollover, 50/30/20, pay-yourself-first, and a coach-built custom plan are all available too — switch later without starting your history over.",
        ],
      },
      {
        heading: "One method for everyone, or a coach who builds yours",
        paragraphs: [
          "EveryDollar's Premium tier bundles live group coaching calls with Ramsey-trained coaches — real people, but a one-to-many class, not someone who works from your actual numbers. Compound's coach option is 1:1: a vetted directory, in-app messaging, and a coach who can see your real budget (read-only, every access logged) and adjust it with you directly. A coach is optional either way — but only one of these is built to scale down to just you.",
        ],
      },
    ],
    chooseThem: [
      "You want a genuinely free budgeting app and don't mind manual entry — EveryDollar's free tier never expires, needs no credit card, and covers zero-based budgeting with unlimited categories.",
      "You're already committed to Dave Ramsey's Baby Steps and want an app built specifically around that framework, debt snowball included.",
    ],
    faq: [
      {
        q: "Does Compound do zero-based budgeting like EveryDollar?",
        a: "Yes. Zero-based is a first-class budget method in Compound — give every dollar a job, allocate to zero, and track category by category. Unlike EveryDollar, it's one of several methods, so you can switch to envelope, 50/30/20, or pay-yourself-first later without losing your history.",
      },
      {
        q: "Is Compound's bank sync free, unlike EveryDollar's?",
        a: "Yes — Plaid bank sync is included at every Compound price point, including the base plan. EveryDollar gates bank sync behind its Premium tier ($17.99/mo or $79.99/yr); its free tier is manual entry only.",
      },
      {
        q: "Can I move my EveryDollar data into Compound?",
        a: "Export your tracked transactions as CSV from EveryDollar (it has a \"Download as CSV\" option at the bottom of a monthly budget) and import that file into Compound (Transactions → Import). QFX and OFX files from your bank work too.",
      },
      {
        q: "Does Compound have a debt snowball like EveryDollar's Baby Steps?",
        a: "Yes — Compound's debt tools support both the snowball and avalanche strategies (EveryDollar's Baby Steps framework is snowball-only), with payment logging and interest-paid tracking.",
      },
      {
        q: "Is Compound cheaper than EveryDollar Premium?",
        a: `Compound Base is $${PRICE_MONTHLY_USD}/mo or $${PRICE_ANNUAL_USD}/yr and includes bank sync. EveryDollar Premium is $17.99/mo or $79.99/yr for the same sync — EveryDollar's free manual-entry tier is the only way to pay less, and it can't connect a bank at all.`,
      },
    ],
    disclaimer:
      "EveryDollar is a registered trademark of Lampo Licensing, LLC, d/b/a Ramsey Solutions. Make It Compound is not affiliated with or endorsed by Ramsey Solutions. Competitor details and prices reflect public information as of July 2026 and may have changed — always check everydollar.com for current pricing.",
  },

  copilot: {
    slug: "copilot",
    name: "Copilot Money",
    metaTitle: "Compound vs Copilot Money (2026)",
    metaDescription:
      "Copilot Money vs Make It Compound: ML categorization, bank sync, budget methods, Android support, and a human-coach layer Copilot doesn't have.",
    heroEyebrow: "Compound vs Copilot Money",
    heroHeadline: "Copilot's Polish — Without Leaving Half Your Household on the Bench",
    heroSubtitle:
      "Copilot Money is the design-led favorite for Apple households. Here's how Compound compares for anyone who isn't all-in on iPhone and Mac — plus the real reasons Copilot still wins for some people.",
    verdict:
      "If your whole household lives on iPhone and Mac and you want a beautifully designed tracker with strong ML categorization, Copilot Money is genuinely good at that. Choose Compound if anyone in your household is on Android, you want a real budget method instead of a smart tracking layer, or you want a human financial coach — Copilot offers none of those.",
    themLabel: "Copilot Money",
    rows: [
      { feature: "Bank sync", compound: COMPOUND.sync, them: "Bank sync on every paid tier — there's no free tier at all" },
      { feature: "Budgeting method", compound: COMPOUND.budget, them: "A smart, rules-based monthly budget layered on top of tracking — no named method, and no choice of one" },
      { feature: "Transaction categorization", compound: COMPOUND.ai, them: "ML-based auto-categorization — one of the app's most-praised features" },
      { feature: "Subscription detection", compound: COMPOUND.subs, them: "Automatic recurring-transaction detection with a dedicated monthly review" },
      { feature: "Net worth & investments", compound: COMPOUND.networth, them: "Real-time net worth plus investment performance and index benchmarking — a genuine strength" },
      { feature: "Household", compound: COMPOUND.household, them: "Account sharing with a partner via a magic-link invite — not a distinct household billing model" },
      { feature: "Human coach option", compound: COMPOUND.coach, them: "None" },
      { feature: "Platforms", compound: "Web, iOS, and Android", them: "iPhone, iPad, and Mac, plus a web app added December 2025 — still no Android app" },
      { feature: "Price", compound: COMPOUND.price, them: "$13/mo, or $95/yr (about $7.92/mo effective)" },
      { feature: "Free trial", compound: COMPOUND.trial, them: "About 1 month via the App Store" },
    ],
    sections: [
      {
        heading: "Beautiful tracking is not a budget method",
        paragraphs: [
          "Copilot's design and its ML-based categorization are legitimately excellent — reviewers single both out, and they're real reasons people love it. But underneath the polish, its budget is a smart rules layer on top of transaction tracking, not a named method you choose. Compound treats the method itself as the product: zero-based, envelope with rollover, 50/30/20, pay-yourself-first, or a coach-built custom plan, each with its own dashboard and its own math, and AI categorization doing the same tedious sorting work Copilot's ML does.",
        ],
      },
      {
        heading: "The device your family actually uses",
        paragraphs: [
          "Copilot added a web app in December 2025, but the product is still built Apple-first — iPhone, iPad, and Mac — with no Android app. If one partner carries an Android phone, they're locked out of the native app entirely. Compound runs on web, iOS, and Android from one household subscription, plus offers something Copilot doesn't build toward at all: an optional human financial coach who can see your real budget and help you act on it.",
        ],
      },
    ],
    chooseThem: [
      "Your whole household is on iPhone and Mac and you want the most polished, design-led tracking experience available — Copilot's interface and ML categorization are genuinely excellent.",
      "You mainly want automatic net worth and investment tracking with less emphasis on a structured monthly budget.",
    ],
    faq: [
      {
        q: "Does Copilot Money work on Android?",
        a: "No. Copilot is built for iPhone, iPad, and Mac; it added a web app in December 2025 but still has no native Android app. Compound runs on web, iOS, and Android from one subscription.",
      },
      {
        q: "Is Compound cheaper than Copilot Money?",
        a: `Compound Base is $${PRICE_MONTHLY_USD}/mo or $${PRICE_ANNUAL_USD}/yr. Copilot is $13/mo or $95/yr (about $7.92/mo billed annually) — Compound is cheaper monthly and close annually, and one Compound subscription covers your whole household.`,
      },
      {
        q: "Does Compound have Copilot's AI categorization?",
        a: "Yes — Compound layers AI categorization under your own rules, plus spending-anomaly alerts and semantic transaction search, which Copilot doesn't have.",
      },
      {
        q: "Can my household use Compound if we're split between iPhone and Android?",
        a: "Yes — Compound is a single app on web, iOS, and Android, with one household subscription and a genuinely shared budget. Copilot's native app excludes Android entirely.",
      },
      {
        q: "Does Compound track net worth and investments like Copilot?",
        a: "Yes — investment accounts sync with holdings and projections, and net worth includes manual property and vehicle assets. Copilot's net-worth and investment-benchmarking tools are a real strength of that app; Compound covers the same ground plus budget methods and a coach option.",
      },
    ],
    disclaimer:
      "Copilot Money is a trademark of Copilot Money, Inc. Make It Compound is not affiliated with or endorsed by Copilot Money. Competitor details and prices reflect public information as of July 2026 and may have changed — always check copilot.money for current pricing.",
  },
};

export const COMPARISON_SLUGS = Object.keys(COMPARISONS);
