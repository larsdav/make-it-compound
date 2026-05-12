const posts = [
  {
    title: "5 Budgeting Mistakes That Are Keeping You Broke",
    excerpt:
      "Most people budget wrong — and they don't even know it. Here are the five most common mistakes and exactly how to fix them.",
    category: "Budgeting",
    date: "May 8, 2026",
    readTime: "5 min read",
  },
  {
    title: "How to Start Investing With Just $100",
    excerpt:
      "You don't need thousands to start building wealth. Here's the exact first step anyone can take today — regardless of income.",
    category: "Investing",
    date: "May 2, 2026",
    readTime: "7 min read",
  },
  {
    title: "The Debt Avalanche Method: Pay Off Debt Faster and Save More",
    excerpt:
      "If you have multiple debts, the avalanche method can save you thousands in interest and shave years off your payoff timeline.",
    category: "Debt Payoff",
    date: "April 25, 2026",
    readTime: "6 min read",
  },
  {
    title: "What Is a Roth IRA and Should You Open One?",
    excerpt:
      "A Roth IRA could be the most powerful retirement tool you're not using. Here's what it is and who it's right for.",
    category: "Retirement",
    date: "April 18, 2026",
    readTime: "8 min read",
  },
  {
    title: "How to Build an Emergency Fund From Scratch",
    excerpt:
      "An emergency fund is the foundation of any solid financial plan. Here's how to start one — even when money is tight.",
    category: "Budgeting",
    date: "April 11, 2026",
    readTime: "5 min read",
  },
  {
    title: "7 Ways to Improve Your Credit Score in 90 Days",
    excerpt:
      "Your credit score affects everything from your mortgage rate to your insurance premiums. Here are seven strategies that actually work.",
    category: "Credit",
    date: "April 4, 2026",
    readTime: "6 min read",
  },
];

const categoryColors: Record<string, string> = {
  Budgeting: "bg-emerald-100 text-emerald-700",
  Investing: "bg-blue-100 text-blue-700",
  "Debt Payoff": "bg-red-100 text-red-700",
  Retirement: "bg-purple-100 text-purple-700",
  Credit: "bg-amber-100 text-amber-700",
};

export default function Blog() {
  return (
    <>
      <section className="bg-slate-900 text-white py-16 lg:py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-3">
            Blog
          </span>
          <h1 className="text-4xl lg:text-5xl font-extrabold mb-3">
            Free Financial Guidance
          </h1>
          <p className="text-slate-300 text-lg max-w-2xl">
            Practical money advice for middle-income families — no jargon, no
            gatekeeping, just clear steps you can take today.
          </p>
        </div>
      </section>

      <section className="py-16 lg:py-24 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {posts.map(({ title, excerpt, category, date, readTime }) => (
              <a
                key={title}
                href="#"
                className="group block bg-slate-50 rounded-2xl p-6 hover:shadow-md transition-shadow"
              >
                <div className="flex items-center justify-between mb-4">
                  <span
                    className={`text-xs font-semibold px-3 py-1 rounded-full ${
                      categoryColors[category] ?? "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {category}
                  </span>
                  <span className="text-xs text-slate-400">{readTime}</span>
                </div>
                <h2 className="font-bold text-slate-900 mb-2 group-hover:text-emerald-700 transition-colors leading-snug">
                  {title}
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed mb-4">
                  {excerpt}
                </p>
                <span className="text-xs text-slate-400">{date}</span>
              </a>
            ))}
          </div>

          <div className="mt-16 bg-emerald-50 rounded-2xl p-8 text-center">
            <h3 className="text-2xl font-bold text-slate-900 mb-2">
              Never Miss a Post
            </h3>
            <p className="text-slate-600 mb-5">
              Join 5,000+ families getting weekly financial tips in their inbox.
            </p>
            <a
              href="#"
              className="inline-block bg-emerald-600 text-white px-6 py-3 rounded-xl font-semibold hover:bg-emerald-700 transition-colors"
            >
              Subscribe to the Newsletter
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
