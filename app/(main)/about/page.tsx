import type { Metadata } from "next";
import Image from "next/image";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Button from "@/components/ui/Button";
import JsonLd from "@/components/seo/JsonLd";

export const metadata: Metadata = {
  alternates: { canonical: "/about" },
  title: "About",
  description:
    "Meet David Larsen — CFEI-certified financial coach helping middle-income families take control of their money and build lasting wealth. Learn the story behind Make It Compound.",
};

const credentials = [
  // {
  //   label: "Certified Coach",
  //   sublabel: "CFEI Certified",
  //   icon: (
  //     <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
  //       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z" />
  //     </svg>
  //   ),
  // },
  {
    label: "1-on-1 Coaching",
    sublabel: "Personalized to your family",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
      </svg>
    ),
  },
  {
    label: "Debt-Free Journey",
    sublabel: "Paid off $40K personally",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
      </svg>
    ),
  },
  {
    label: "Free Resources",
    sublabel: "Tools for every family",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
      </svg>
    ),
  },
];

const whoIHelp = [
  {
    title: "Couples in their 30s",
    desc: "You're building a life together — buying a home, raising kids, juggling two incomes and twice the financial decisions. I help you get on the same page and build a plan you both believe in.",
  },
  {
    title: "Middle-income families",
    desc: "You make decent money. You work hard. But somehow there's never enough left at the end of the month. I help you find the money you're missing and put it to work.",
  },
  {
    title: "First-generation wealth builders",
    desc: "Nobody in your family talked about investing or retirement accounts. You're figuring it out as you go. I give you the foundation — and the confidence — you were never given.",
  },
];

const portraitSlot = (
  <div className="relative rounded-3xl aspect-[3/4] lg:aspect-[4/5] overflow-hidden">
    <Image
      src="/images/portrait.png"
      alt="David Larsen — financial coach"
      fill
      priority
      sizes="(max-width: 1024px) 100vw, 50vw"
      className="object-cover"
    />
  </div>
);

export default function About() {
  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="About"
        headline="I've Been Where You Are"
        subtitle="I'm David Larsen, a certified personal finance coach helping middle-income families build real, lasting wealth — with the income they already have."
        ctas={[
          { label: "Work With Me", href: "/work-with-me", variant: "primary" },
          { label: "Book a Free Call", href: "/book", variant: "light" },
        ]}
        imageSlot={portraitSlot}
      />

      {/* ── Origin story ── */}
      <section className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-16 items-center">
            <div className="space-y-5 text-slate-600 leading-relaxed text-lg">
              <p className="text-brand-green font-semibold text-sm uppercase tracking-wider">
                My story
              </p>
              <h2 className="text-3xl lg:text-4xl font-bold text-brand-black leading-tight">
                Growing up, money was something we worried about — not something we talked about.
              </h2>
              <p>
                My family worked hard. We made decent money. But we never seemed to get ahead. No investments, no emergency fund, credit cards that never got paid off. Money was a source of stress, not security.
              </p>
              <p>
                When I got my first real job, I repeated every pattern I&apos;d grown up with. I spent what I made, avoided looking at my accounts, and told myself I&apos;d figure it out someday.
              </p>
              <p>
                Someday came when I hit rock bottom — $40,000 in debt, no savings, and no idea where my paycheck was going. That was my wake-up call.
              </p>
              <p>
                I spent years learning everything I could about personal finance. I paid off every dollar of debt. I built a real emergency fund. I started investing. And then I realized — <span className="text-brand-black font-semibold">this isn&apos;t complicated. It just needs to be explained the right way, by someone who actually understands what it&apos;s like to be a regular family trying to get ahead.</span>
              </p>
              <p>
                That&apos;s why I became a coach. And that&apos;s why I&apos;m here for you.
              </p>
            </div>

            {/* Story image */}
            <div className="relative rounded-3xl aspect-[4/5] overflow-hidden">
              <Image
                src="/images/growup.jpg"
                alt="Growing up — the origin story behind Make It Compound"
                fill
                sizes="(max-width: 1024px) 100vw, 50vw"
                className="object-cover"
              />
            </div>
          </div>
        </div>
      </section>

      {/* ── Credentials bar ── */}
      <section className="bg-brand-green py-10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap justify-center gap-8 lg:gap-16">
            {credentials.map(({ label, sublabel, icon }) => (
              <div key={label} className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-white/10 text-white flex items-center justify-center shrink-0">
                  {icon}
                </div>
                <div>
                  <div className="text-white font-bold text-sm leading-tight">{label}</div>
                  <div className="text-white/60 text-xs mt-0.5">{sublabel}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
      {/* ── Who I help ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-14">
            <SectionHeading
              eyebrow="Who I Help"
              title="You Don't Need to Be in Crisis to Need a Coach"
              subtitle="Most of the families I work with aren't broke — they're just stuck. Making decent money, working hard, but never quite getting ahead. Sound familiar?"
              goldAccent
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {whoIHelp.map(({ title, desc }) => (
              <div
                key={title}
                className="bg-white rounded-2xl shadow-sm p-7 border-t-4 border-brand-gold/40"
              >
                <h3 className="font-bold text-brand-black mb-3 text-lg">{title}</h3>
                <p className="text-slate-600 leading-relaxed text-sm">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Mission statement pull quote ── */}
      <section className="bg-brand-green py-20 lg:py-28">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <div className="w-10 h-1 bg-brand-gold rounded-full mx-auto mb-10" />
          <blockquote className="text-3xl lg:text-5xl font-bold text-white leading-tight tracking-tight">
            &quot;Make everyday dollars{" "}
            <span className="text-brand-gold">compound</span>{" "}
            into lasting wealth.&quot;
          </blockquote>
          <div className="w-10 h-1 bg-brand-gold rounded-full mx-auto mt-10 mb-8" />
          <p className="text-white/70 text-lg max-w-xl mx-auto leading-relaxed">
            This is the mission behind everything I do. Not get-rich-quick. Not
            luck or inheritance. Just smart, consistent decisions — made by real
            families, with real incomes, over real time.
          </p>
        </div>
      </section>

      {/* ── CTA ── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <SectionHeading
            title="Ready to Write Your Own Story?"
            subtitle="Let's have a real conversation about your money — where it's going, where you want it to go, and how to close that gap."
            goldAccent
          />
          <div className="flex flex-col sm:flex-row gap-4 justify-center mt-10">
            <Button href="/book" variant="primary" size="lg">
              Book a Free Discovery Call
            </Button>
            {/* <Button href="/courses" variant="secondary" size="lg">
              Explore Courses
            </Button> */}
          </div>
        </div>
      </section>

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Person",
          name: "David Larsen",
          url: "https://makeitcompound.com/about",
          jobTitle: "Financial Coach",
          worksFor: {
            "@type": "Organization",
            name: "Make It Compound",
            url: "https://makeitcompound.com",
          },
          description:
            "CFEI-certified financial coach helping middle-income families build lasting wealth through budgeting, debt payoff, and investing.",
          sameAs: [
            "https://youtube.com/makeitcompound",
            "https://instagram.com/makeitcompound",
          ],
        }}
      />
    </>
  );
}
