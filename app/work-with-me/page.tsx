import Link from "next/link";

const packages = [
  {
    name: "Discovery Call",
    price: "Free",
    duration: "30 minutes",
    desc: "Not sure where to start? Let's talk. We'll discuss your current situation, your goals, and figure out the best path forward — no commitment required.",
    includes: [
      "Financial situation assessment",
      "Identify your #1 financial priority",
      "Personalized next-step recommendation",
      "No pitch, no pressure",
    ],
    cta: "Book Your Free Call",
    href: "/book",
    highlight: false,
  },
  {
    name: "Foundations Package",
    price: "$597",
    duration: "6 weeks",
    desc: "Build a rock-solid financial foundation. Perfect for families who want to get organized, stop the bleeding, and build real momentum.",
    includes: [
      "3 one-on-one coaching sessions (60 min each)",
      "Custom budget and spending plan",
      "Debt payoff strategy",
      "Emergency fund plan",
      "Email support between sessions",
      "Full resource library access",
    ],
    cta: "Get Started",
    href: "/book",
    highlight: false,
  },
  {
    name: "Transformation Package",
    price: "$1,497",
    duration: "3 months",
    desc: "The complete financial overhaul. We go deep — budgeting, debt, investing, retirement, and long-term wealth building.",
    includes: [
      "8 one-on-one coaching sessions (60 min each)",
      "Comprehensive financial plan",
      "Investment account setup and strategy",
      "Retirement planning roadmap",
      "Unlimited email support",
      "Full resource library access",
      "Progress tracking dashboard",
      "30-day post-program check-in",
    ],
    cta: "Apply Now",
    href: "/book",
    highlight: true,
  },
];

const steps = [
  {
    step: "01",
    title: "Book a Free Call",
    desc: "We start with a no-pressure 30-minute discovery call to learn about your goals and see if we're a good fit.",
  },
  {
    step: "02",
    title: "Build Your Plan",
    desc: "I create a personalized financial plan based on your specific income, goals, debts, and dreams.",
  },
  {
    step: "03",
    title: "Do the Work",
    desc: "We work together through coaching sessions with real accountability, real support, and real results.",
  },
  {
    step: "04",
    title: "See the Change",
    desc: "You gain confidence, momentum, and a clear roadmap to the financial future your family deserves.",
  },
];

const testimonials = [
  {
    name: "Sarah M.",
    loc: "Dallas, TX",
    quote:
      '"I paid off $22,000 in debt in 18 months. I never thought that was possible. The coaching changed everything."',
  },
  {
    name: "Marcus & Tanya J.",
    loc: "Atlanta, GA",
    quote:
      '"We finally have a budget that works AND we\'re investing for the first time. We feel like we\'re actually winning now."',
  },
  {
    name: "Lisa R.",
    loc: "Phoenix, AZ",
    quote:
      '"I went from dreading my bank account to checking it daily. The confidence I\'ve built is priceless."',
  },
];

export default function WorkWithMe() {
  return (
    <>
      {/* Hero */}
      <section className="bg-slate-900 text-white py-16 lg:py-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="inline-block text-emerald-400 font-semibold text-sm uppercase tracking-wider mb-3">
            Work With Me
          </span>
          <h1 className="text-4xl lg:text-5xl font-extrabold mb-3">
            Real Coaching. Real Results.
          </h1>
          <p className="text-slate-300 text-lg max-w-2xl">
            Personalized financial coaching built around your life, your goals,
            and your income. This isn't generic advice — it's a plan made for
            you.
          </p>
        </div>
      </section>

      {/* Process */}
      <section className="py-16 bg-slate-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-extrabold text-slate-900 text-center mb-12">
            How It Works
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {steps.map(({ step, title, desc }) => (
              <div key={step} className="text-center">
                <div className="text-5xl font-extrabold text-emerald-200 mb-3">
                  {step}
                </div>
                <h3 className="font-bold text-slate-900 mb-2">{title}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Packages */}
      <section className="py-20 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-extrabold text-slate-900 mb-3">
              Coaching Packages
            </h2>
            <p className="text-slate-600 max-w-xl mx-auto">
              All packages are invoiced directly — no on-site payment processing,
              just a simple and personal relationship.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {packages.map(({ name, price, duration, desc, includes, cta, href, highlight }) => (
              <div
                key={name}
                className={`rounded-2xl p-6 lg:p-8 flex flex-col border-2 ${
                  highlight
                    ? "border-emerald-500 bg-emerald-50 shadow-lg"
                    : "border-slate-100 bg-white"
                }`}
              >
                {highlight && (
                  <div className="inline-block self-start bg-emerald-600 text-white text-xs font-bold px-3 py-1 rounded-full mb-4">
                    Most Popular
                  </div>
                )}
                <h3 className="text-xl font-bold text-slate-900 mb-1">{name}</h3>
                <div className="text-3xl font-extrabold text-slate-900 mb-1">
                  {price}
                </div>
                <div className="text-sm text-slate-500 mb-4">{duration}</div>
                <p className="text-slate-600 text-sm leading-relaxed mb-5">
                  {desc}
                </p>
                <ul className="space-y-2 flex-1 mb-6">
                  {includes.map((item) => (
                    <li
                      key={item}
                      className="flex items-start gap-2 text-sm text-slate-700"
                    >
                      <span className="text-emerald-600 font-bold mt-0.5">
                        +
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
                <Link
                  href={href}
                  className={`block text-center px-5 py-3 rounded-xl font-semibold transition-colors ${
                    highlight
                      ? "bg-emerald-600 text-white hover:bg-emerald-700"
                      : "bg-slate-900 text-white hover:bg-slate-700"
                  }`}
                >
                  {cta}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Testimonials */}
      <section className="py-16 bg-slate-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-extrabold text-slate-900 text-center mb-10">
            What Clients Are Saying
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map(({ name, loc, quote }) => (
              <div key={name} className="bg-white rounded-2xl p-6 shadow-sm">
                <p className="text-slate-700 italic mb-4 leading-relaxed text-sm">
                  {quote}
                </p>
                <div>
                  <div className="font-bold text-slate-900 text-sm">{name}</div>
                  <div className="text-slate-400 text-xs">{loc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-slate-900 py-16 text-white text-center">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-extrabold mb-3">
            Your Next Step Is One Conversation Away
          </h2>
          <p className="text-slate-400 text-lg mb-7">
            Book your free 30-minute discovery call. Let's figure out what's
            possible for your family.
          </p>
          <Link
            href="/book"
            className="inline-block bg-emerald-600 text-white px-10 py-4 rounded-xl font-bold text-lg hover:bg-emerald-500 transition-colors"
          >
            Book My Free Call
          </Link>
        </div>
      </section>
    </>
  );
}
