import Link from "next/link";

const resources = [
  {
    title: "Monthly Budget Template",
    desc: "A zero-based budget template built for real families. Track income, expenses, and savings all in one place.",
    type: "Free Download",
    format: "Google Sheets / Excel",
    tag: "Budgeting",
    color: "bg-emerald-50 border-emerald-200",
    tagColor: "bg-emerald-100 text-emerald-700",
  },
  {
    title: "Debt Payoff Calculator",
    desc: "Enter your balances, interest rates, and monthly payments — see exactly when you'll be debt-free.",
    type: "Free Tool",
    format: "Interactive Calculator",
    tag: "Debt",
    color: "bg-red-50 border-red-200",
    tagColor: "bg-red-100 text-red-700",
  },
  {
    title: "Investment Starter Guide",
    desc: "A step-by-step guide to opening your first investment account, choosing funds, and setting up auto-invest.",
    type: "Free Guide",
    format: "PDF",
    tag: "Investing",
    color: "bg-blue-50 border-blue-200",
    tagColor: "bg-blue-100 text-blue-700",
  },
  {
    title: "Emergency Fund Savings Tracker",
    desc: "Track your progress toward a fully funded emergency fund with this visual savings goal tracker.",
    type: "Free Download",
    format: "Printable PDF",
    tag: "Savings",
    color: "bg-amber-50 border-amber-200",
    tagColor: "bg-amber-100 text-amber-700",
  },
  {
    title: "Retirement Readiness Checklist",
    desc: "Are you on track for retirement? Run through this 15-point checklist to find out — and learn what to do next.",
    type: "Free Checklist",
    format: "PDF",
    tag: "Retirement",
    color: "bg-purple-50 border-purple-200",
    tagColor: "bg-purple-100 text-purple-700",
  },
  {
    title: "Credit Score Improvement Roadmap",
    desc: "A 90-day action plan to boost your credit score — step by step, week by week.",
    type: "Free Roadmap",
    format: "PDF",
    tag: "Credit",
    color: "bg-slate-50 border-slate-200",
    tagColor: "bg-slate-100 text-slate-700",
  },
];

export default function Resources() {
  return (
    <>
      <section className="bg-slate-900 text-white py-16 lg:py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-3">
            Resources
          </span>
          <h1 className="text-4xl lg:text-5xl font-extrabold mb-3">
            Free Tools & Downloads
          </h1>
          <p className="text-slate-300 text-lg max-w-2xl">
            Everything you need to start taking control of your money —
            completely free. No credit card, no catch.
          </p>
        </div>
      </section>

      <section className="py-16 lg:py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {resources.map(({ title, desc, type, format, tag, color, tagColor }) => (
              <div
                key={title}
                className={`rounded-2xl border p-6 flex flex-col ${color}`}
              >
                <div className="flex items-start justify-between mb-4">
                  <span
                    className={`text-xs font-semibold px-3 py-1 rounded-full ${tagColor}`}
                  >
                    {tag}
                  </span>
                  <span className="text-xs text-slate-400">{format}</span>
                </div>
                <h2 className="font-bold text-slate-900 mb-2 leading-snug">
                  {title}
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed flex-1 mb-5">
                  {desc}
                </p>
                <a
                  href="#"
                  className="block bg-slate-900 text-white px-4 py-2.5 rounded-lg text-sm font-semibold text-center hover:bg-slate-700 transition-colors"
                >
                  {type} — Get It Free
                </a>
              </div>
            ))}
          </div>

          <div className="mt-16 bg-slate-900 rounded-2xl p-10 text-center text-white">
            <h3 className="text-3xl font-bold mb-3">
              Want Personalized Guidance?
            </h3>
            <p className="text-slate-400 mb-7 text-lg">
              Free tools are great — but nothing beats a tailored plan built
              just for your family.
            </p>
            <Link
              href="/book"
              className="inline-block bg-emerald-600 text-white px-8 py-4 rounded-xl font-bold text-lg hover:bg-emerald-500 transition-colors"
            >
              Book a Free Discovery Call
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
