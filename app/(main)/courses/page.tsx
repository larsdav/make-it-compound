import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Button from "@/components/ui/Button";
import Accordion from "@/components/ui/Accordion";
import { EXTERNAL_LINKS } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/courses" },
  title: "Courses",
  description:
    "Self-paced financial courses for busy families. Learn budgeting, debt payoff, and investing at your own pace. Start seeing results immediately.",
};

const courses = [
  {
    title: "The Compound Wealth Blueprint",
    tag: "Most Popular",
    tagline: "The complete financial overhaul",
    desc: "The only course you'll ever need to build wealth on a middle income. We cover every pillar — budgeting, saving, debt payoff, and investing — in one structured, step-by-step program.",
    duration: "6 weeks",
    lessons: "24 lessons",
    level: "All levels",
    price: "$297",
    learns: [
      "Build a zero-based budget that actually sticks",
      "Eliminate debt faster with the avalanche and snowball methods",
      "Open and automate your first investment accounts",
      "Create a retirement roadmap tailored to your timeline",
    ],
    coverAccent: "from-brand-green to-emerald-800",
    coverIcon: (
      <svg className="w-12 h-12 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
      </svg>
    ),
  },
  {
    title: "Debt-Free in 24 Months",
    tag: null,
    tagline: "Destroy your debt, free your cash flow",
    desc: "A proven, week-by-week system to eliminate consumer debt in two years or less. Comes with a built-in payoff calculator, weekly action steps, and the exact mindset shifts that make it stick.",
    duration: "4 weeks",
    lessons: "16 lessons",
    level: "Beginner",
    price: "$147",
    learns: [
      "List and prioritize every debt using two proven methods",
      "Find hidden money in your current budget to accelerate payoff",
      "Negotiate interest rates and avoid common debt traps",
      "Stay motivated through the middle — where most people quit",
    ],
    coverAccent: "from-rose-700 to-red-900",
    coverIcon: (
      <svg className="w-12 h-12 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
      </svg>
    ),
  },
  {
    title: "Investing 101: Zero to First Portfolio",
    tag: null,
    tagline: "Start building wealth this month",
    desc: "Everything a first-time investor needs to go from confused to confident. Open an account, choose your first funds, and set up automatic investing — all in 30 days or less.",
    duration: "3 weeks",
    lessons: "12 lessons",
    level: "Beginner",
    price: "$97",
    learns: [
      "Understand stocks, index funds, ETFs, and bonds in plain English",
      "Choose the right account type: 401(k), Roth IRA, or brokerage",
      "Select low-cost, diversified funds without getting overwhelmed",
      "Set up automatic contributions so you invest on autopilot",
    ],
    coverAccent: "from-blue-700 to-indigo-900",
    coverIcon: (
      <svg className="w-12 h-12 text-white/80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
      </svg>
    ),
  },
];

const results = [
  {
    quote:
      "I finished the Blueprint in 5 weeks and immediately restructured our entire budget. We found $600/month we didn't know we had.",
    name: "Priya K.",
    location: "Houston, TX",
  },
  {
    quote:
      "Debt-Free in 24 Months is exactly what the name says. I'm on track to be done in 20. The weekly structure kept me accountable.",
    name: "Derek W.",
    location: "Charlotte, NC",
  },
  {
    quote:
      "I always thought investing was for rich people. Investing 101 showed me I was wrong — I opened my Roth IRA the same week I finished module 2.",
    name: "Jasmine T.",
    location: "Seattle, WA",
  },
];

const faqs = [
  {
    question: "Do I need any prior financial knowledge to take these courses?",
    answer:
      "Not at all. Every course is built for beginners — I explain every term, concept, and step in plain English. If you can read a grocery receipt, you have everything you need to get started.",
  },
  {
    question: "How long do I have access to the course content?",
    answer:
      "Lifetime access. Buy it once and it's yours forever — including any future updates I make to the material. Go at your own pace, rewatch lessons as many times as you need.",
  },
  {
    question: "What if I fall behind or can't keep up with the pace?",
    answer:
      "These are fully self-paced — there are no live sessions or deadlines. The weekly structure is a recommendation, not a requirement. Many students complete courses faster or slower than the suggested timeline depending on their schedule.",
  },
  {
    question: "Is there a refund policy?",
    answer:
      "Yes — if you complete less than 30% of the course and feel it wasn't right for you, reach out within 14 days of purchase for a full refund. I want you to feel confident investing in yourself.",
  },
  {
    question: "How is this different from free YouTube videos on personal finance?",
    answer:
      "YouTube gives you random information. These courses give you a structured system — in the right order, with the right context, and action steps at the end of every lesson. You're not just learning; you're implementing. That's what gets results.",
  },
];

export default function Courses() {
  const teachableBase =
    EXTERNAL_LINKS.teachable === "#" ? "#" : EXTERNAL_LINKS.teachable;

  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Courses"
        headline="Learn at Your Own Pace"
        subtitle="Self-paced programs built for busy families. Real systems, real structure, real results — on your schedule."
        align="center"
      />

      {/* ── Course cards ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="space-y-8">
            {courses.map(
              ({
                title,
                tag,
                tagline,
                desc,
                duration,
                lessons,
                level,
                price,
                learns,
                coverAccent,
                coverIcon,
              }) => (
                <div
                  key={title}
                  className="bg-white rounded-3xl shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-5"
                >
                  {/* Cover image placeholder */}
                  <div
                    className={`lg:col-span-2 bg-gradient-to-br ${coverAccent} flex flex-col items-center justify-center p-10 min-h-52 lg:min-h-0 relative`}
                  >
                    {tag && (
                      <span className="absolute top-4 left-4 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
                        {tag}
                      </span>
                    )}
                    {coverIcon}
                    <p className="text-white/50 text-xs font-semibold uppercase tracking-widest mt-5">
                      {level} · {duration} · {lessons}
                    </p>
                  </div>

                  {/* Content */}
                  <div className="lg:col-span-3 p-8 lg:p-10 flex flex-col justify-between gap-7">
                    <div>
                      <p className="text-brand-gold font-semibold text-sm mb-1">{tagline}</p>
                      <h2 className="text-2xl font-bold text-brand-black mb-3 leading-snug">
                        {title}
                      </h2>
                      <p className="text-slate-600 leading-relaxed text-sm mb-6">{desc}</p>

                      <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-3">
                        What you&apos;ll learn
                      </p>
                      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {learns.map((item) => (
                          <li
                            key={item}
                            className="flex items-start gap-2.5 text-sm text-slate-700"
                          >
                            <svg
                              className="w-4 h-4 text-brand-green shrink-0 mt-0.5"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2.5}
                                d="M5 13l4 4L19 7"
                              />
                            </svg>
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="flex items-center justify-between pt-6 border-t border-stone-100">
                      <span className="text-3xl font-bold text-brand-black">{price}</span>
                      <Button href={teachableBase} variant="primary" size="md">
                        Enroll Now →
                      </Button>
                    </div>
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      </section>

      {/* ── Not sure where to start ── */}
      <section className="bg-brand-green py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            Not sure where to start?
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Let&apos;s Figure It Out Together
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Book a free 30-minute call and I&apos;ll point you to the right course
            for your situation — no upsell, no pressure.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Button href="/book" variant="primary" size="lg">
              Book a Free Call
            </Button>
            <Button href="/work-with-me" variant="light" size="lg">
              Explore 1-on-1 Coaching
            </Button>
          </div>
        </div>
      </section>

      {/* ── Student results ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Student Results"
              title="Real People. Real Progress."
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {results.map(({ quote, name, location }) => (
              <div
                key={name}
                className="bg-white rounded-2xl shadow-sm p-7 border-l-4 border-brand-gold"
              >
                <p className="text-slate-700 leading-relaxed mb-5 text-sm">&quot;{quote}&quot;</p>
                <div>
                  <p className="font-bold text-brand-black text-sm">{name}</p>
                  <p className="text-slate-400 text-xs">{location}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── FAQ ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-12">
            <SectionHeading
              eyebrow="Questions"
              title="Frequently Asked"
              goldAccent
            />
          </div>
          <Accordion items={faqs} />
          <div className="mt-12 text-center">
            <p className="text-slate-500 text-sm mb-4">
              Still have questions? I&apos;m happy to help.
            </p>
            <Button href="/book" variant="secondary" size="md">
              Book a Free Call
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
