import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import PageHero from "@/components/layout/PageHero";
import Button from "@/components/ui/Button";
import TrackedLink from "@/components/ui/TrackedLink";
import Card from "@/components/ui/Card";
import SectionHeading from "@/components/ui/SectionHeading";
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

export const revalidate = 3600;

interface Post {
  _id: string;
  title: string;
  slug: { current: string };
  publishedAt: string | null;
  excerpt: string | null;
}

async function getLatestPosts(): Promise<Post[]> {
  if (!process.env.NEXT_PUBLIC_SANITY_PROJECT_ID || process.env.NEXT_PUBLIC_SANITY_PROJECT_ID === "placeholder") {
    return [];
  }
  return client.fetch(
    `*[_type == "post"] | order(publishedAt desc) [0..2] {
      _id,
      title,
      slug,
      publishedAt,
      excerpt
    }`,
    {},
    { cache: 'force-cache' }
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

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

const heroImageSlot = (
  <div className="relative rounded-3xl aspect-[4/3] overflow-hidden">
    <Image
      src="/images/lifestyle.jpg"
      alt="Family working on their finances together"
      fill
      priority
      sizes="(max-width: 1024px) 100vw, 50vw"
      className="object-cover"
    />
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
        ]}
        footnote={
          <TrackedLink
            href="/free-budget-kit"
            className="text-white/60 text-sm underline underline-offset-4 hover:text-white transition-colors"
          >
            Or grab the free Family Budget Starter Kit
          </TrackedLink>
        }
        imageSlot={heroImageSlot}
      />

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
                  <span className="text-4xl lg:text-6xl font-bold text-stone-200 leading-none select-none">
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

      {/* ── 7. Latest from the Blog ── */}
      {latestPosts.length > 0 && (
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
          </div>
        </section>
      )}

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
