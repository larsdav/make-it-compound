import type { Metadata } from "next";
import PageHero from "@/components/layout/PageHero";
import SectionHeading from "@/components/ui/SectionHeading";
import Button from "@/components/ui/Button";
import JsonLd from "@/components/seo/JsonLd";

export const metadata: Metadata = {
  title: "About",
  description:
    "Meet David Larsen — CFEI-certified financial coach helping middle-income families take control of their money and build lasting wealth. Learn the story behind Make It Compound.",
};

const credentials = [
  {
    label: "Certified Coach",
    sublabel: "CFEI Certified",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z" />
      </svg>
    ),
  },
  // {
  //   label: "10+ Years",
  //   sublabel: "Finance background",
  //   icon: (
  //     <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
  //       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
  //     </svg>
  //   ),
  // },
  // {
  //   label: "200+ Families",
  //   sublabel: "Coached to results",
  //   icon: (
  //     <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
  //       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
  //     </svg>
  //   ),
  // },
  // {
  //   label: "Speaker & Writer",
  //   sublabel: "Workshops & media",
  //   icon: (
  //     <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
  //       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z" />
  //     </svg>
  //   ),
  // },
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
  <div className="bg-white/10 rounded-3xl aspect-[3/4] lg:aspect-[4/5] flex flex-col items-center justify-center gap-3 text-white/30">
    <svg className="w-16 h-16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
    </svg>
    <span className="text-sm">Portrait photo</span>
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
                When I got my first real job, I repeated every pattern I'd grown up with. I spent what I made, avoided looking at my accounts, and told myself I'd figure it out someday.
              </p>
              <p>
                Someday came when I hit rock bottom — $40,000 in debt, no savings, and no idea where my paycheck was going. That was my wake-up call.
              </p>
              <p>
                I spent years learning everything I could about personal finance. I paid off every dollar of debt. I built a real emergency fund. I started investing. And then I realized — <span className="text-brand-black font-semibold">this isn't complicated. It just needs to be explained the right way, by someone who actually understands what it's like to be a regular family trying to get ahead.</span>
              </p>
              <p>
                That's why I became a coach. And that's why I'm here for you.
              </p>
            </div>

            {/* Story image */}
            <div className="bg-brand-green-light rounded-3xl aspect-[4/5] flex flex-col items-center justify-center gap-3 text-brand-green/30">
              <svg className="w-16 h-16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="text-sm">Lifestyle photo</span>
            </div>
          </div>
        </div>
      </section>

      {/* ── Credentials bar ── */}
      <section className="bg-brand-green py-12">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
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
            "Make everyday dollars{" "}
            <span className="text-brand-gold">compound</span>{" "}
            into lasting wealth."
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
