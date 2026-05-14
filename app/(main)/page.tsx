import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import SectionHeading from "@/components/ui/SectionHeading";
// import Avatar from "@/components/ui/Avatar";
import JsonLd from "@/components/seo/JsonLd";
import { client } from "@/lib/sanity";

export const metadata: Metadata = {
  title: {
    absolute: "Make It Compound | Personal Finance Coaching for Families",
  },
  description:
    "Turning everyday dollars into lasting wealth. Financial coaching and free resources for middle-income families ready to build real financial confidence.",
  alternates: { canonical: "/" },
};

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

// const stats = [
//   { value: "200+", label: "Families helped" },
//   { value: "4.9★", label: "Average rating" },
//   { value: "5 yrs", label: "Experience" },
// ];

const steps = [
  {
    number: "01",
    title: "Learn",
    desc: "Understand exactly where your money goes and what's possible with the income you already have.",
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
      </svg>
    ),
  },
  {
    number: "02",
    title: "Plan",
    desc: "Build a personalized roadmap — budget, debt payoff, investing, and retirement — all mapped to your life.",
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
      </svg>
    ),
  },
  {
    number: "03",
    title: "Compound",
    desc: "Watch small, consistent decisions build into real, lasting wealth — for you and the next generation.",
    icon: (
      <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
      </svg>
    ),
  },
];

// const testimonials = [
//   {
//     name: "Sarah M.",
//     location: "Dallas, TX",
//     quote:
//       "I paid off $22,000 in debt in 18 months. I never thought that was possible. The coaching changed everything.",
//   },
//   {
//     name: "Marcus & Tanya J.",
//     location: "Atlanta, GA",
//     quote:
//       "We finally have a budget that works AND we're investing for the first time. We feel like we're actually winning now.",
//   },
//   {
//     name: "Lisa R.",
//     location: "Phoenix, AZ",
//     quote:
//       "I went from dreading my bank account to checking it daily. The confidence I've built is priceless.",
//   },
// ];

// const courses = [
//   {
//     title: "The Compound Wealth Blueprint",
//     desc: "The complete roadmap to building wealth on a middle income. Budgeting, saving, debt payoff, and investing — all in one place.",
//     meta: "6 weeks · 24 lessons",
//     price: "$297",
//     highlight: true,
//   },
//   {
//     title: "Debt-Free in 24 Months",
//     desc: "A proven system to eliminate consumer debt in two years or less, with calculators and weekly action steps.",
//     meta: "4 weeks · 16 lessons",
//     price: "$147",
//     highlight: false,
//   },
//   {
//     title: "Investing 101: From Zero to First Portfolio",
//     desc: "Open an account, pick your first funds, and automate your investing in 30 days.",
//     meta: "3 weeks · 12 lessons",
//     price: "$97",
//     highlight: false,
//   },
// ];

// const publications = ["Forbes", "NerdWallet", "Business Insider", "The Motley Fool", "CNBC"];

const heroImageSlot = (
  <div className="bg-white/10 rounded-3xl aspect-[4/3] flex flex-col items-center justify-center gap-3 text-white/30">
    <svg className="w-14 h-14" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
    </svg>
    <span className="text-sm">Lifestyle photo</span>
  </div>
);

export default async function Home() {
  const latestPosts = await getLatestPosts();

  return (
    <>
      {/* ── 1. Hero ── */}
      <PageHero
        eyebrow="Financial Coaching for Real Families"
        headline="Turn Everyday Dollars Into Lasting Wealth"
        subtitle="Make everyday dollars compound into lasting wealth — with the income you already have."
        ctas={[
          { label: "Book a Free Call", href: "/book", variant: "primary" },
          // { label: "View Courses", href: "/courses", variant: "light" },
        ]}
        footnote={
          <Link
            href="/free-budget-kit"
            className="text-white/60 text-sm underline underline-offset-4 hover:text-white transition-colors"
          >
            Or grab the free Family Budget Starter Kit
          </Link>
        }
        imageSlot={heroImageSlot}
      />

      {/* ── 2. Trust bar — hidden until real stats are available ── */}
      {/* <div className="bg-white border-b border-stone-100">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="grid grid-cols-3 divide-x divide-stone-100 text-center">
            {stats.map(({ value, label }) => (
              <div key={label} className="px-6 py-2">
                <div className="text-2xl lg:text-3xl font-bold text-brand-gold">
                  {value}
                </div>
                <div className="text-sm text-slate-500 mt-0.5">{label}</div>
              </div>
            ))}
          </div>
        </div>
      </div> */}

      {/* ── 3. How It Works ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-16">
            <SectionHeading
              eyebrow="The Method"
              title="Simple Steps. Real Results."
              subtitle="No complicated strategies. No jargon. Just a clear path from where you are to where you want to be."
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
            {steps.map(({ number, title, desc, icon }) => (
              <div key={title}>
                <div className="flex items-center gap-4 mb-5">
                  <div className="w-14 h-14 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center shrink-0">
                    {icon}
                  </div>
                  <span className="text-6xl font-bold text-stone-200 leading-none select-none">
                    {number}
                  </span>
                </div>
                <h3 className="text-xl font-bold text-brand-black mb-2">{title}</h3>
                <p className="text-slate-600 leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── 4. As Seen In — hidden until real press coverage exists ── */}
      {/* <section className="py-12 bg-white border-y border-stone-100">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-center text-xs font-bold text-slate-400 uppercase tracking-widest mb-8">
            As Seen In
          </p>
          <div className="flex flex-wrap items-center justify-center gap-10 lg:gap-16">
            {publications.map((pub) => (
              <span
                key={pub}
                className="text-slate-300 font-bold text-xl lg:text-2xl tracking-tight"
              >
                {pub}
              </span>
            ))}
          </div>
        </div>
      </section> */}

      {/* ── 5. Testimonials — hidden until real client testimonials are collected ── */}
      {/* <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Client Stories"
              title="Real Families. Real Results."
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map(({ name, location, quote }) => (
              <Card key={name} className="p-6 lg:p-8 flex flex-col justify-between gap-6">
                <div>
                  <div className="flex gap-1 mb-4">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <svg key={i} className="w-4 h-4 fill-brand-gold" viewBox="0 0 20 20">
                        <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                      </svg>
                    ))}
                  </div>
                  <p className="text-slate-700 leading-relaxed">"{quote}"</p>
                </div>
                <div className="flex items-center gap-3">
                  <Avatar name={name} size="sm" />
                  <div>
                    <div className="font-semibold text-brand-black text-sm">{name}</div>
                    <div className="text-xs text-slate-400">{location}</div>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      </section> */}

      {/* ── 6. Courses Preview — hidden until courses are available ── */}
      {/* <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 mb-12">
            <SectionHeading
              eyebrow="Courses"
              title="Learn at Your Own Pace"
              subtitle="Self-paced courses built for busy families — start seeing results immediately."
              align="left"
              goldAccent
            />
            <Link
              href="/courses"
              className="text-brand-green font-semibold text-sm hover:text-brand-gold transition-colors whitespace-nowrap"
            >
              View all courses →
            </Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {courses.map(({ title, desc, meta, price, highlight }) => (
              <Card
                key={title}
                className={`p-6 flex flex-col ${highlight ? "ring-2 ring-brand-gold" : ""}`}
              >
                {highlight && (
                  <span className="inline-block self-start bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full mb-4">
                    Most Popular
                  </span>
                )}
                <h3 className="font-bold text-brand-black text-lg leading-snug mb-2">
                  {title}
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed flex-1 mb-5">{desc}</p>
                <div className="flex items-center justify-between pt-4 border-t border-stone-100 mb-4">
                  <span className="text-xs text-slate-400">{meta}</span>
                  <span className="font-bold text-brand-black">{price}</span>
                </div>
                <Button href="/courses" variant="secondary" size="sm">
                  Learn More
                </Button>
              </Card>
            ))}
          </div>
        </div>
      </section> */}

      {/* ── 7. Latest from the Blog ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 mb-12">
            <SectionHeading
              eyebrow="Blog"
              title="Free Financial Guidance"
              subtitle="Practical money advice for middle-income families — no jargon, no gatekeeping."
              align="left"
              goldAccent
            />
            <Link
              href="/blog"
              className="text-brand-green font-semibold text-sm hover:text-brand-gold transition-colors whitespace-nowrap"
            >
              View all posts →
            </Link>
          </div>
          {latestPosts.length === 0 ? (
            <p className="text-slate-400 text-center py-12">
              No posts yet.{" "}
              <Link href="/studio" className="text-brand-green hover:underline">
                Add one in Studio →
              </Link>
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {latestPosts.map(({ _id, title, slug, publishedAt, excerpt }) => (
                <Link key={_id} href={`/blog/${slug.current}`} className="group block">
                  <Card className="p-6 h-full group-hover:shadow-md transition-shadow">
                    <div className="text-xs text-slate-400 mb-3">
                      {publishedAt ? formatDate(publishedAt) : "Draft"}
                    </div>
                    <h3 className="font-bold text-brand-black mb-2 group-hover:text-brand-green transition-colors leading-snug">
                      {title}
                    </h3>
                    {excerpt && (
                      <p className="text-sm text-slate-600 leading-relaxed line-clamp-3">
                        {excerpt}
                      </p>
                    )}
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Organization",
          name: "Make It Compound",
          url: "https://makeitcompound.com",
          description:
            "Financial coaching and education for middle-income families. Turning everyday dollars into lasting wealth.",
          founder: {
            "@type": "Person",
            name: "David Larsen",
          },
          sameAs: [
            "https://youtube.com/makeitcompound",
            "https://instagram.com/makeitcompound",
          ],
        }}
      />

      {/* ── 8. Final CTA ── */}
      <section className="bg-brand-green py-20 lg:py-28 text-white text-center">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-4">
            Ready to start?
          </p>
          <h2 className="text-4xl lg:text-5xl font-bold leading-tight mb-5">
            Your Financial Breakthrough Starts Here
          </h2>
          <p className="text-white/75 text-lg mb-10 leading-relaxed">
            Stop guessing. Start building. Book a free 30-minute discovery call
            today — no pressure, no pitch.
          </p>
          <Button href="/book" variant="primary" size="lg">
            Book Your Free Call
          </Button>
          <p className="mt-6">
            <Link
              href="/free-budget-kit"
              className="text-brand-gold text-sm hover:text-amber-300 transition-colors"
            >
              Not ready yet? Start with the free kit →
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
