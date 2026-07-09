import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Client Onboarding Kit — Full Contents",
  description:
    "The full Financial Coach's Client Onboarding Kit: 20-question intake questionnaire, 60-minute first-session agenda, and the budget-method fit quiz.",
  // Ungated by design (soft gate — the capture form on /coaches/toolkit is the
  // point, not DRM) but kept out of search so the landing page stays the entry.
  robots: { index: false, follow: false },
};

/**
 * /coaches/toolkit/kit — the actual lead-magnet content, ungated + noindex.
 * Coaches print this / save as PDF, so the layout is print-friendly:
 * sections avoid page breaks, the nav/footer chrome and the product CTA are
 * hidden in print, and body text stays high-contrast. Methodology-neutral —
 * no budgeting brand is favored; the four client-facing methods are described
 * generically.
 */

// ── Section 1: Client Intake Questionnaire ────────────────────────────────────

const INTAKE_SECTIONS: Array<{ heading: string; questions: string[] }> = [
  {
    heading: "Money history & mindset",
    questions: [
      "How was money handled in the home you grew up in — and what did that teach you?",
      "Finish this sentence: \"When I think about my finances, I mostly feel ___.\"",
      "What's the best financial decision you've ever made? The one you most regret?",
      "When you and your spouse/partner talk about money (if applicable), how does it usually go?",
    ],
  },
  {
    heading: "Income & cash flow",
    questions: [
      "What does your household income look like — salaried, hourly, commission, seasonal, self-employed, or a mix?",
      "How predictable is it month to month? What's a strong month vs. a lean one?",
      "When do you get paid (weekly, biweekly, twice-monthly, irregular)?",
      "Do you know roughly what you spend in a typical month? What's your honest guess?",
    ],
  },
  {
    heading: "Debts & obligations",
    questions: [
      "List every debt you carry — balance, minimum payment, and interest rate if you know it (credit cards, auto, student loans, medical, personal, family loans, mortgage).",
      "Which debt bothers you the most — regardless of size — and why?",
      "Are any bills currently past due, in collections, or in a hardship plan?",
      "Who else depends on your income (kids, parents, anyone you help regularly)?",
    ],
  },
  {
    heading: "Stress points & habits",
    questions: [
      "What money situation, if it happened tomorrow, would sink you? (Car repair, job loss, medical bill…)",
      "Where does money \"leak\" for you — the spending you don't plan but keeps happening?",
      "On a scale of 1–10, how much does money stress you right now? What would move that number down by two points?",
      "What budgeting have you tried before (apps, spreadsheets, envelopes, nothing)? What made you stop?",
    ],
  },
  {
    heading: "Goals & the win",
    questions: [
      "If we worked together for 12 months and it went perfectly, what would be different in your life?",
      "What's the ONE thing you want handled in the next 90 days?",
      "How much do you currently have in savings you could reach in an emergency?",
      "Is there anything about your money you haven't told anyone that I should know to actually help you?",
    ],
  },
];

// ── Section 2: First-Session Agenda ───────────────────────────────────────────

const AGENDA: Array<{ time: string; title: string; detail: string }> = [
  {
    time: "0–10 min",
    title: "Rapport & ground rules",
    detail:
      "Thank them for the intake — it takes courage. Set the frame: no judgment, no selling, everything confidential. Ask: \"What made you reach out now, rather than six months ago?\" The answer is your real mandate for the engagement.",
  },
  {
    time: "10–25 min",
    title: "Review the intake together",
    detail:
      "Walk their answers back to them and let them correct you. Reflect the stress points in their own words. Circle two numbers on paper: monthly take-home income and total minimum debt payments. Most clients have never seen those side by side.",
  },
  {
    time: "25–35 min",
    title: "Pick ONE quick win",
    detail:
      "Choose a single action they can complete before the next session — cancel one unused subscription, open a separate savings account, call one creditor, or automate one bill. One win they achieve beats five they abandon. Write it down and have them say it out loud.",
  },
  {
    time: "35–50 min",
    title: "Choose a budgeting approach",
    detail:
      "Use the Budget-Method Fit Quiz (Section 3) to pick between envelope, zero-based, 50/30/20, and pay-yourself-first. Explain each in one sentence, run the quiz, and let the CLIENT make the final call — a method they chose is a method they'll defend.",
  },
  {
    time: "50–60 min",
    title: "Homework & cadence",
    detail:
      "Assign exactly two pieces of homework: the quick win, plus one setup step for their chosen method (label envelopes, list fixed bills, set the transfer, or draft categories). Book the next two sessions before they leave — biweekly for the first month, then monthly. Ask them to rate the session 1–10 and what would make it a 10.",
  },
];

// ── Section 3: Budget-Method Fit Quiz ─────────────────────────────────────────

const QUIZ: Array<{ question: string; options: [string, string, string, string] }> = [
  {
    question: "When money leaves your hands, which feels most true?",
    options: [
      "I need to physically SEE what's left or I overspend.",
      "I want every dollar to have a written job before the month starts.",
      "I just want simple guardrails, not line items.",
      "As long as savings happens first, I don't want to track the rest.",
    ],
  },
  {
    question: "How do you feel about detailed tracking?",
    options: [
      "Fine, if it's tangible — cash in hand beats numbers on a screen.",
      "I actually like it — give me the spreadsheet.",
      "I'll abandon anything that takes more than 10 minutes a week.",
      "I'd rather automate everything and check in monthly.",
    ],
  },
  {
    question: "Your income is best described as…",
    options: [
      "Regular, and I mostly spend on everyday variable stuff.",
      "Regular or irregular — either way I want full control of it.",
      "Regular, and I want a set-and-forget split.",
      "Regular, with room to save before anything else.",
    ],
  },
  {
    question: "What's broken your budgets before?",
    options: [
      "Swiping the card without feeling it.",
      "Vague categories — \"miscellaneous\" ate everything.",
      "Too many categories — I quit from the paperwork.",
      "Saving whatever was \"left over\" — nothing ever was.",
    ],
  },
  {
    question: "Which sentence sounds most like you?",
    options: [
      "\"When the envelope is empty, I stop.\"",
      "\"I want to know where every dollar went.\"",
      "\"Just tell me the rule of thumb.\"",
      "\"Pay the future me first.\"",
    ],
  },
  {
    question: "How much time will you realistically give your budget each week?",
    options: [
      "A weekly cash-and-reset ritual works for me.",
      "30+ minutes — I'll do the detail if it gets results.",
      "10 minutes, tops.",
      "Almost none — automation or bust.",
    ],
  },
  {
    question: "What's your biggest money goal right now?",
    options: [
      "Stop overspending on day-to-day categories.",
      "Dig out of debt with a precise plan.",
      "Get stable without overhauling my life.",
      "Build savings and investments consistently.",
    ],
  },
  {
    question: "When you get an unexpected $500, what actually happens?",
    options: [
      "It disappears into daily spending within two weeks.",
      "I'd feel better assigning it on paper immediately.",
      "Some gets spent, some saved — no system to it.",
      "It should go straight to savings before I see it.",
    ],
  },
];

const SCORING: Array<{ letter: string; method: string; blurb: string }> = [
  {
    letter: "A",
    method: "Envelope budgeting",
    blurb:
      "Tactile spenders who need hard, visible limits. Fund envelopes (cash or digital) per category; when one is empty, spending stops. Best first move: pick 4–6 problem categories only — don't envelope everything.",
  },
  {
    letter: "B",
    method: "Zero-based budgeting",
    blurb:
      "Detail-tolerant clients and aggressive debt payoff. Every dollar of income gets a job until income minus assignments equals zero. Best first move: list fixed bills, then assign the rest in order of priority.",
  },
  {
    letter: "C",
    method: "50/30/20",
    blurb:
      "Overwhelmed or time-poor clients who need guardrails, not line items. Roughly 50% needs, 30% wants, 20% saving and debt beyond minimums. Best first move: sort last month's spending into just the three buckets.",
  },
  {
    letter: "D",
    method: "Pay-yourself-first",
    blurb:
      "Steady earners with savings goals and low tolerance for tracking. Automate the savings transfer on payday; everything after it is spendable. Best first move: set the automatic transfer this week, even if it's small.",
  },
];

export default function CoachToolkitKitPage() {
  return (
    <div className="bg-white">
      {/* Hide the site chrome when a coach prints / saves this as a PDF. */}
      <style>{`@media print { header, footer, nav { display: none !important; } }`}</style>

      {/* ── Title block ── */}
      <section className="bg-gradient-deep-evergreen text-paper py-14 lg:py-20 print:bg-none print:text-brand-black print:py-6">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3 print:text-gold-deep">
            The Financial Coach&apos;s
          </p>
          <h1 className="text-3xl lg:text-5xl font-bold leading-tight mb-4 print:text-brand-black">
            Client Onboarding Kit
          </h1>
          <p className="text-white/75 leading-relaxed print:text-gray-600">
            Three tools for the first month of any coaching engagement: an intake
            questionnaire, a 60-minute first-session agenda, and a quiz that matches each
            client to a budgeting method. Methodology-neutral — print it, adapt it, make it
            yours.
          </p>
        </div>
      </section>

      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16 print:py-4 space-y-16 print:space-y-8">
        {/* ── Section 1: Intake questionnaire ── */}
        <section>
          <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-2">
            Section 1
          </p>
          <h2 className="text-2xl lg:text-3xl font-bold text-brand-black mb-3">
            Client Intake Questionnaire
          </h2>
          <p className="text-gray-600 text-sm leading-relaxed mb-8">
            Send this 2–3 days before the first session. Tell the client: honest beats
            polished, rough numbers beat no numbers, and nothing they write will be judged.
          </p>

          <div className="space-y-8">
            {INTAKE_SECTIONS.map((group, gi) => (
              <div key={group.heading} className="break-inside-avoid">
                <h3 className="font-bold text-brand-black mb-3">{group.heading}</h3>
                <ol className="space-y-3">
                  {group.questions.map((q, qi) => {
                    const n =
                      INTAKE_SECTIONS.slice(0, gi).reduce((s, g) => s + g.questions.length, 0) +
                      qi +
                      1;
                    return (
                      <li key={q} className="flex gap-3 text-sm text-gray-700 leading-relaxed">
                        <span className="shrink-0 font-bold text-brand-green w-6">{n}.</span>
                        <span>{q}</span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
          </div>
        </section>

        {/* ── Section 2: First-session agenda ── */}
        <section className="break-before-page">
          <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-2">
            Section 2
          </p>
          <h2 className="text-2xl lg:text-3xl font-bold text-brand-black mb-3">
            First-Session Agenda (60 minutes)
          </h2>
          <p className="text-gray-600 text-sm leading-relaxed mb-8">
            The goal of session one is not a finished budget. It&apos;s trust, one quick win,
            and a method the client chose. Keep to the clock — running long on the intake
            review steals the time that makes them come back.
          </p>

          <div className="space-y-5">
            {AGENDA.map((item) => (
              <div key={item.time} className="flex gap-4 break-inside-avoid">
                <div className="shrink-0 w-20 pt-0.5">
                  <span className="inline-block text-xs font-bold text-brand-green bg-brand-green-light px-2 py-1 rounded-full whitespace-nowrap">
                    {item.time}
                  </span>
                </div>
                <div className="border-l-2 border-brand-green/15 pl-4 pb-1">
                  <p className="font-bold text-brand-black mb-1">{item.title}</p>
                  <p className="text-sm text-gray-700 leading-relaxed">{item.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ── Section 3: Budget-method fit quiz ── */}
        <section className="break-before-page">
          <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-2">
            Section 3
          </p>
          <h2 className="text-2xl lg:text-3xl font-bold text-brand-black mb-3">
            Budget-Method Fit Quiz
          </h2>
          <p className="text-gray-600 text-sm leading-relaxed mb-8">
            Read each question aloud in the session (or hand it over as a worksheet) and have
            the client circle A, B, C, or D — whichever is <em>most</em> true, even if none is
            perfect. Tally the letters at the end.
          </p>

          <ol className="space-y-6">
            {QUIZ.map((q, i) => (
              <li key={q.question} className="break-inside-avoid">
                <p className="font-bold text-brand-black mb-2">
                  {i + 1}. {q.question}
                </p>
                <ul className="space-y-1.5">
                  {q.options.map((opt, oi) => (
                    <li key={opt} className="flex gap-2.5 text-sm text-gray-700 leading-relaxed">
                      <span className="shrink-0 font-bold text-brand-green w-5">
                        {String.fromCharCode(65 + oi)}.
                      </span>
                      <span>{opt}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          <div className="mt-10 bg-brand-cream rounded-2xl p-6 lg:p-8 break-inside-avoid print:border print:border-stone-200">
            <h3 className="font-bold text-brand-black mb-1">Scoring key</h3>
            <p className="text-sm text-gray-600 leading-relaxed mb-5">
              The most-circled letter is the starting method. A 2-way tie? Start with the
              simpler of the two (C and D are simpler than A and B) — you can always add
              structure later; taking it away feels like failure.
            </p>
            <div className="space-y-4">
              {SCORING.map((s) => (
                <div key={s.letter} className="flex gap-3">
                  <span className="shrink-0 w-8 h-8 rounded-full bg-brand-green text-white flex items-center justify-center font-bold text-sm">
                    {s.letter}
                  </span>
                  <div>
                    <p className="font-bold text-brand-black text-sm mb-0.5">
                      Mostly {s.letter}&apos;s → {s.method}
                    </p>
                    <p className="text-sm text-gray-700 leading-relaxed">{s.blurb}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── Light product CTA (hidden in print) ── */}
        <section className="print:hidden border-t border-stone-200 pt-10 text-center">
          <p className="text-gray-600 text-sm leading-relaxed mb-4 max-w-xl mx-auto">
            Run this whole workflow in <strong className="text-brand-black">Compound for
            Coaches</strong> — live client dashboards, every budgeting method above built in,
            and sponsored seats so your clients never see a bill.
          </p>
          <Link
            href="/coaches/apply"
            className="inline-flex items-center justify-center bg-brand-green text-white font-bold px-7 py-3.5 rounded-2xl hover:bg-emerald-800 transition-colors text-sm"
          >
            Apply as a Coach →
          </Link>
        </section>
      </div>
    </div>
  );
}
