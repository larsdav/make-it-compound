const courses = [
  {
    title: "The Compound Wealth Blueprint",
    desc: "The complete roadmap to building wealth on a middle income. Covers budgeting, saving, debt payoff, and investing — all in one place.",
    level: "All Levels",
    duration: "6 weeks",
    modules: "24 lessons",
    price: "$297",
    highlight: true,
    href: "#",
  },
  {
    title: "Debt-Free in 24 Months",
    desc: "A proven system to eliminate consumer debt in two years or less. Includes calculators, worksheets, and weekly action steps.",
    level: "Beginner",
    duration: "4 weeks",
    modules: "16 lessons",
    price: "$147",
    highlight: false,
    href: "#",
  },
  {
    title: "Investing 101: From Zero to First Portfolio",
    desc: "Everything a first-time investor needs to know. Open an account, pick your first funds, and automate your investing in 30 days.",
    level: "Beginner",
    duration: "3 weeks",
    modules: "12 lessons",
    price: "$97",
    highlight: false,
    href: "#",
  },
];

export default function Courses() {
  return (
    <>
      <section className="bg-slate-900 text-white py-16 lg:py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-3">
            Courses
          </span>
          <h1 className="text-4xl lg:text-5xl font-extrabold mb-3">
            Learn at Your Own Pace
          </h1>
          <p className="text-slate-300 text-lg max-w-2xl">
            Self-paced courses designed for busy families. Go at your speed,
            revisit any time, and start seeing results immediately.
          </p>
        </div>
      </section>

      <section className="py-16 lg:py-24 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="space-y-6">
            {courses.map(
              ({ title, desc, level, duration, modules, price, highlight, href }) => (
                <div
                  key={title}
                  className={`rounded-2xl p-6 lg:p-8 border-2 ${
                    highlight
                      ? "border-emerald-500 bg-emerald-50"
                      : "border-slate-100 bg-white"
                  }`}
                >
                  {highlight && (
                    <div className="inline-block bg-emerald-600 text-white text-xs font-bold px-3 py-1 rounded-full mb-4">
                      Most Popular
                    </div>
                  )}
                  <div className="flex flex-col lg:flex-row lg:items-start gap-6">
                    <div className="flex-1">
                      <h2 className="text-2xl font-bold text-slate-900 mb-2">
                        {title}
                      </h2>
                      <p className="text-slate-600 mb-4 leading-relaxed">
                        {desc}
                      </p>
                      <div className="flex flex-wrap gap-4 text-sm text-slate-500">
                        {[level, duration, modules].map((detail) => (
                          <span key={detail} className="flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                            {detail}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col items-start lg:items-end gap-3 shrink-0">
                      <div className="text-3xl font-bold text-slate-900">
                        {price}
                      </div>
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`px-6 py-3 rounded-xl font-semibold transition-colors ${
                          highlight
                            ? "bg-emerald-600 text-white hover:bg-emerald-700"
                            : "bg-slate-900 text-white hover:bg-slate-700"
                        }`}
                      >
                        Enroll Now
                      </a>
                    </div>
                  </div>
                </div>
              )
            )}
          </div>

          <div className="mt-12 bg-slate-50 rounded-2xl p-8 text-center">
            <h3 className="text-xl font-bold text-slate-900 mb-2">
              Not sure which course is right for you?
            </h3>
            <p className="text-slate-600 mb-5">
              Book a free 30-minute call and I'll point you to exactly what fits
              your situation.
            </p>
            <a
              href="/book"
              className="inline-block bg-emerald-600 text-white px-6 py-3 rounded-xl font-semibold hover:bg-emerald-700 transition-colors"
            >
              Book a Free Call
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
