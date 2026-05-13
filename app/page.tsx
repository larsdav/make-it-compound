import Link from "next/link";
import { client } from "@/lib/sanity";

interface Post {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  excerpt: string | null;
}

async function getLatestPosts(): Promise<Post[]> {
  return client.fetch(
    `*[_type == "post"] | order(publishedAt desc) [0..2] {
      _id,
      title,
      slug,
      publishedAt,
      excerpt
    }`,
    {},
    { next: { revalidate: 60 } }
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

const pillars = [
  {
    title: "Budgeting That Works",
    desc: "Build a zero-based budget that fits your real life — not a spreadsheet fantasy.",
    bg: "bg-emerald-50",
    accent: "bg-emerald-600",
  },
  {
    title: "Investing Basics",
    desc: "Start building wealth with even $50 a month. Stocks, index funds, and more — simplified.",
    bg: "bg-blue-50",
    accent: "bg-blue-600",
  },
  {
    title: "Debt Payoff",
    desc: "Use the avalanche or snowball method to destroy your debt and free up cash flow.",
    bg: "bg-red-50",
    accent: "bg-red-500",
  },
  {
    title: "Retirement Accounts",
    desc: "Understand your 401(k), IRA, and Roth options so you can retire on your own terms.",
    bg: "bg-purple-50",
    accent: "bg-purple-600",
  },
  {
    title: "Credit Building",
    desc: "Improve your credit score, understand utilization, and unlock better financial tools.",
    bg: "bg-amber-50",
    accent: "bg-amber-500",
  },
];

const stats = [
  { value: "500+", label: "Families Coached" },
  { value: "10K+", label: "YouTube Subscribers" },
  { value: "5K+", label: "Newsletter Readers" },
  { value: "4.9 / 5", label: "Average Rating" },
];

export default async function Home() {
  const latestPosts = await getLatestPosts();
  return (
    <>
      {/* Hero */}
      <section className="bg-slate-900 text-white py-24 lg:py-32">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-3xl">
            <span className="inline-block bg-emerald-600/20 text-emerald-400 text-sm font-semibold px-3 py-1 rounded-full mb-6 tracking-wide">
              Financial Coaching for Real Families
            </span>
            <h1 className="text-5xl lg:text-7xl font-extrabold leading-tight mb-6">
              Turn Everyday Dollars Into{" "}
              <span className="text-emerald-400">Lasting Wealth</span>
            </h1>
            <p className="text-xl text-slate-300 mb-10 max-w-2xl leading-relaxed">
              Financial freedom isn't just for the wealthy. I help
              middle-income families build real, lasting wealth — one smart
              decision at a time.
            </p>
            <div className="flex flex-col sm:flex-row gap-4">
              <Link
                href="/book"
                className="bg-emerald-600 text-white px-8 py-4 rounded-xl font-bold text-lg text-center hover:bg-emerald-500 transition-colors"
              >
                Book a Free Call
              </Link>
              <Link
                href="/resources"
                className="border-2 border-slate-600 text-white px-8 py-4 rounded-xl font-bold text-lg text-center hover:border-slate-400 transition-colors"
              >
                Free Resources
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Stats bar */}
      <div className="bg-emerald-600 py-5">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-white text-center">
            {stats.map(({ value, label }) => (
              <div key={label}>
                <div className="text-2xl font-bold">{value}</div>
                <div className="text-sm text-emerald-100">{label}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Content pillars */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-14">
            <h2 className="text-4xl font-extrabold text-slate-900 mb-4">
              Everything You Need to Win With Money
            </h2>
            <p className="text-lg text-slate-600 max-w-2xl mx-auto">
              From budgeting basics to investing strategies — simple, actionable
              content built for real life.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {pillars.map(({ title, desc, bg, accent }) => (
              <div key={title} className={`${bg} rounded-2xl p-6`}>
                <div className={`w-2 h-10 ${accent} rounded-full mb-4`} />
                <h3 className="text-lg font-bold text-slate-900 mb-2">
                  {title}
                </h3>
                <p className="text-slate-600 text-sm leading-relaxed">{desc}</p>
              </div>
            ))}
            {/* 6th card: CTA */}
            <div className="bg-slate-900 rounded-2xl p-6 flex flex-col justify-between">
              <div>
                <div className="w-2 h-10 bg-emerald-400 rounded-full mb-4" />
                <h3 className="text-lg font-bold text-white mb-2">
                  Ready to Get Started?
                </h3>
                <p className="text-slate-400 text-sm leading-relaxed">
                  Book a free discovery call and let's map out your personal
                  financial roadmap.
                </p>
              </div>
              <Link
                href="/book"
                className="mt-6 bg-emerald-600 text-white px-4 py-2.5 rounded-lg text-sm font-semibold text-center hover:bg-emerald-500 transition-colors"
              >
                Book a Free Call
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* About teaser */}
      <section className="py-20 lg:py-28 bg-slate-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
            <div className="bg-slate-200 rounded-2xl aspect-square lg:aspect-[4/3] flex items-center justify-center text-slate-400 text-sm">
              Photo placeholder
            </div>
            <div>
              <span className="inline-block text-emerald-600 font-semibold text-sm uppercase tracking-wider mb-3">
                Your Coach
              </span>
              <h2 className="text-4xl font-extrabold text-slate-900 mb-5">
                I've Been Where You Are
              </h2>
              <p className="text-slate-600 leading-relaxed mb-4">
                I grew up in a middle-income household where money was always
                tight and never talked about. I made every mistake in the book
                — credit card debt, no savings, zero investing.
              </p>
              <p className="text-slate-600 leading-relaxed mb-8">
                Now I help families just like mine do what I wish someone had
                taught me sooner: build real, lasting wealth with the income you
                already have.
              </p>
              <Link
                href="/about"
                className="inline-block bg-slate-900 text-white px-6 py-3 rounded-xl font-semibold hover:bg-slate-700 transition-colors"
              >
                My Full Story
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Blog teaser */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-end justify-between mb-12">
            <div>
              <h2 className="text-4xl font-extrabold text-slate-900 mb-2">
                Latest From the Blog
              </h2>
              <p className="text-slate-600">
                Free financial guidance, every week.
              </p>
            </div>
            <Link
              href="/blog"
              className="text-emerald-600 font-semibold text-sm hover:text-emerald-700 hidden sm:block"
            >
              View all posts →
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {latestPosts.map(({ _id, title, slug, publishedAt, excerpt }) => (
              <Link
                key={_id}
                href={`/blog/${slug.current}`}
                className="group block bg-slate-50 rounded-2xl p-6 hover:bg-emerald-50 transition-colors"
              >
                <div className="text-xs text-slate-400 mb-3">
                  {publishedAt ? formatDate(publishedAt) : "Draft"}
                </div>
                <h3 className="font-bold text-slate-900 mb-2 group-hover:text-emerald-700 transition-colors leading-snug">
                  {title}
                </h3>
                {excerpt && (
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {excerpt}
                  </p>
                )}
              </Link>
            ))}
          </div>
          <div className="text-center mt-8 sm:hidden">
            <Link
              href="/blog"
              className="text-emerald-600 font-semibold text-sm hover:text-emerald-700"
            >
              View all posts →
            </Link>
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-slate-900 py-20 text-white text-center">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-4xl font-extrabold mb-4">
            Your Financial Breakthrough Starts Here
          </h2>
          <p className="text-slate-300 text-lg mb-8">
            Stop guessing. Start building. Book a free 30-minute discovery call
            today.
          </p>
          <Link
            href="/book"
            className="inline-block bg-emerald-600 text-white px-10 py-4 rounded-xl font-bold text-lg hover:bg-emerald-500 transition-colors"
          >
            Book Your Free Call
          </Link>
        </div>
      </section>
    </>
  );
}
