import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Button from "@/components/ui/Button";
import TrackedLink from "@/components/ui/TrackedLink";

export const metadata: Metadata = {
  alternates: { canonical: "/work-with-me" },
  title: "Work With Me",
  description:
    "1-on-1 financial coaching for middle-income families. Choose from a Clarity Call, a 3-month program, or full 6-month coaching. Book your free discovery call today.",
};

const packages = [
  {
    name: "Clarity Call",
    tagline: "One session. Real direction.",
    price: "$297",
    desc: "Not sure where to start? This single focused session cuts through the noise and gives you a clear picture of where you stand and exactly what to do next.",
    includes: [
      "60-minute 1-on-1 coaching session",
      "Full financial situation assessment",
      "Identify your #1 money priority",
      "Personalized next-step action plan",
      "Session recording to revisit anytime",
    ],
    cta: "Book a Clarity Call",
  },
  {
    name: "90-Day Coaching",
    tagline: "Weekly coaching. Real momentum.",
    price: "Custom",
    desc: "The signature program. We work together week by week to build every piece of your financial life — budget, debt, investing, and the habits that make it stick.",
    includes: [
      "12 weekly 1-on-1 coaching sessions (60 min)",
      "Custom budget and spending plan",
      "Personalized debt payoff strategy",
      "Investment account setup and roadmap",
      "Emergency fund and savings plan",
      "Email support between sessions",
      "Full resource library access",
    ],
    cta: "Apply for 90-Day Coaching",
    featured: true,
  },
  {
    name: "Family Financial Plan",
    tagline: "Complete. Comprehensive. Lasting.",
    price: "Custom",
    desc: "The most thorough engagement I offer. We go deep on every aspect of your family's financial life — building a plan designed to serve you for years, not just months.",
    includes: [
      "Everything in 90-Day Coaching",
      "Complete family financial audit",
      "Retirement and estate planning overview",
      "Long-term wealth building strategy",
      "Couples / family communication sessions",
      "Unlimited email support",
      "30-day post-program follow-up",
    ],
    cta: "Apply for Family Plan",
  },
];

const whoItsFor = [
  {
    title: "The Overwhelmed Earner",
    desc: "You make decent money but it disappears before the month ends — and you have no idea where it goes.",
  },
  {
    title: "The Debt-Stressed Family",
    desc: "Credit cards, car payments, student loans. You're juggling it all and need a real plan to get free.",
  },
  {
    title: "The First-Gen Builder",
    desc: "Nobody taught you this stuff growing up. You're ready to be the one who breaks the cycle.",
  },
  {
    title: "The Late Starter",
    desc: "You feel behind on retirement or investing. It's not too late — and I'll show you exactly where to begin.",
  },
  {
    title: "The Dual-Income Couple",
    desc: "Two incomes, two money mindsets. You need a shared plan you both actually believe in.",
  },
  {
    title: "The Almost-There Family",
    desc: "You're doing okay but know you could be doing better. You want a coach to push you further, faster.",
  },
];

const steps = [
  {
    number: "01",
    title: "Book a Discovery Call",
    desc: "Start with a free 30-minute conversation. We talk about your situation, your goals, and what's standing in the way.",
  },
  {
    number: "02",
    title: "Choose Your Path",
    desc: "Together we decide which engagement fits your life and your goals. No pressure, no upsell — just the right fit.",
  },
  {
    number: "03",
    title: "Do the Work",
    desc: "We meet regularly, build your plan, and work through every piece of your financial life with real accountability.",
  },
  {
    number: "04",
    title: "See the Change",
    desc: "You gain clarity, confidence, and a roadmap that works — and the skills to keep building long after we're done.",
  },
];

// const testimonials = [
//   {
//     quote:
//       "I paid off $22,000 in debt in 18 months. I never thought that was possible for someone like me. The coaching didn't just change my finances — it changed how I think about money entirely.",
//     name: "Sarah M.",
//     location: "Dallas, TX",
//   },
//   {
//     quote:
//       "We finally have a budget that works AND we're investing for the first time in our lives. We went from fighting about money to actually having a plan together. We feel like we're winning.",
//     name: "Marcus & Tanya J.",
//     location: "Atlanta, GA",
//   },
// ];

export default function WorkWithMe() {
  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Work With Me"
        headline="Personalized Coaching Built Around Your Life"
        subtitle="This isn't generic advice pulled from a blog post. It's a custom plan built for your income, your goals, and your family — with someone in your corner every step of the way."
        ctas={[
          { label: "Book a Free Discovery Call", href: "/book", variant: "primary" },
          { label: "See Packages", href: "#packages", variant: "light" },
        ]}
      />

      {/* ── Packages ── */}
      <section id="packages" className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Coaching Packages"
              title="Find the Right Fit"
              subtitle="Every package is invoiced directly — no on-site payments, no complicated setup. Just a clear, personal working relationship."
              goldAccent
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {packages.map(({ name, tagline, price, desc, includes, cta, featured }) => (
              <div
                key={name}
                className={`relative flex flex-col bg-white rounded-2xl shadow-sm border-t-4 ${
                  featured
                    ? "border-brand-gold shadow-lg"
                    : "border-brand-green/30"
                }`}
              >
                {featured && (
                  <div className="absolute -top-4 left-1/2 -translate-x-1/2">
                    <span className="bg-brand-gold text-brand-black text-xs font-bold px-4 py-1.5 rounded-full shadow-sm">
                      Most Popular
                    </span>
                  </div>
                )}

                <div className="p-7 lg:p-8 flex flex-col flex-1">
                  <div className="mb-5">
                    <div className="flex items-start justify-between gap-3 mb-1">
                      <h3 className="text-2xl font-bold text-brand-black">{name}</h3>
                      <span className="text-brand-green font-bold text-lg shrink-0 mt-0.5">{price}</span>
                    </div>
                    <p className="text-brand-gold font-semibold text-sm">{tagline}</p>
                  </div>

                  <p className="text-slate-600 leading-relaxed mb-6 text-sm">{desc}</p>

                  <div className="mb-8 flex-1">
                    <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-3">
                      What&apos;s included
                    </p>
                    <ul className="space-y-2.5">
                      {includes.map((item) => (
                        <li key={item} className="flex items-start gap-2.5 text-sm text-slate-700">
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

                  <Button
                    href="/book"
                    variant={featured ? "primary" : "secondary"}
                    size="md"
                    className="w-full"
                  >
                    {cta}
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <p className="text-center text-sm text-slate-400 mt-8">
            Not sure which package is right for you?{" "}
            <TrackedLink href="/book" className="text-brand-green font-medium hover:text-brand-gold transition-colors">
              Book a free call and we&apos;ll figure it out together.
            </TrackedLink>
          </p>
          <p className="text-center text-xs text-slate-300 mt-3">
            All packages invoiced directly · No subscriptions · Pricing discussed on your free discovery call
          </p>
        </div>
      </section>

      {/* ── Is This For You? ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Is This Right For You?"
              title="You Don't Have to Be Broke to Benefit From Coaching"
              subtitle="You just have to be ready. Here's who gets the most out of working together:"
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {whoItsFor.map(({ title, desc }) => (
              <div
                key={title}
                className="flex gap-4 p-5 rounded-2xl bg-brand-green-light"
              >
                <div className="mt-1 w-5 h-5 rounded-full bg-brand-green shrink-0 flex items-center justify-center">
                  <svg
                    className="w-3 h-3 text-white"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={3}
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                </div>
                <div>
                  <h3 className="font-bold text-brand-black mb-1 text-sm">{title}</h3>
                  <p className="text-slate-600 text-sm leading-relaxed">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Process ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-16">
            <SectionHeading
              eyebrow="How It Works"
              title="From First Call to Real Results"
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8">
            {steps.map(({ number, title, desc }, index) => (
              <div key={number} className="relative">
                {/* Connector line */}
                {index < steps.length - 1 && (
                  <div className="hidden lg:block absolute top-7 left-full w-full h-px bg-brand-green/20 -translate-y-1/2 z-0" />
                )}
                <div className="relative z-10 w-14 h-14 rounded-2xl bg-brand-green flex items-center justify-center mb-5">
                  <span className="text-white font-bold text-sm">{number}</span>
                </div>
                <h3 className="font-bold text-brand-black mb-2">{title}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Testimonials — hidden until real client testimonials are collected ── */}
      {/* <section className="py-20 lg:py-28 bg-brand-green">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14 text-center">
            <span className="inline-block text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
              Client Stories
            </span>
            <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight">
              In Their Own Words
            </h2>
            <div className="mt-3 h-1 w-12 bg-brand-gold rounded-full mx-auto" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {testimonials.map(({ quote, name, location }) => (
              <div
                key={name}
                className="bg-white/10 rounded-2xl p-8 border border-white/10"
              >
                <div className="flex gap-1 mb-5">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <svg key={i} className="w-4 h-4 fill-brand-gold" viewBox="0 0 20 20">
                      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                    </svg>
                  ))}
                </div>
                <p className="text-white/90 leading-relaxed mb-6 text-lg">
                  "{quote}"
                </p>
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-brand-gold/30 flex items-center justify-center text-brand-gold font-bold text-sm shrink-0">
                    {name.charAt(0)}
                  </div>
                  <div>
                    <div className="font-semibold text-white text-sm">{name}</div>
                    <div className="text-white/50 text-xs">{location}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section> */}

      {/* ── Final CTA ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-4">
            Your next step
          </p>
          <h2 className="text-3xl lg:text-5xl font-bold text-brand-black leading-tight mb-5">
            One Conversation Can Change Everything
          </h2>
          <p className="text-slate-600 text-lg leading-relaxed mb-10">
            Book a free 30-minute discovery call. We&apos;ll talk about where you are,
            where you want to go, and what the right path forward looks like for
            your family. No pressure. No pitch.
          </p>
          <Button href="/book" variant="primary" size="lg">
            Book Your Free Discovery Call
          </Button>
          <p className="text-slate-400 text-sm mt-4">
            Free · 30 minutes · No commitment required
          </p>
        </div>
      </section>
    </>
  );
}
