import type { Metadata } from "next";
import Link from "next/link";
import { client } from "@/lib/sanity";
import { SOCIAL_LINKS } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Thank You | Make It Compound",
  robots: { index: false, follow: false },
};

// ─── Data ────────────────────────────────────────────────────────────────────

interface RecentPost {
  _id: string;
  title: string;
  slug: { current: string };
  excerpt: string | null;
}

async function getRecentPosts(): Promise<RecentPost[]> {
  return client.fetch(
    `*[_type == "post"] | order(publishedAt desc) [0..2] {
      _id, title, slug, excerpt
    }`,
    {},
    { next: { revalidate: 3600 } }
  );
}

// ─── Variants ────────────────────────────────────────────────────────────────

const variants = {
  kit: {
    eyebrow: "You're in!",
    headline: "Your kit is on its way!",
    message:
      "Check your inbox — you should receive an email with your download link within the next few minutes. If you don't see it, check your spam folder and mark us as safe.",
    steps: [
      {
        number: "01",
        title: "Download your kit",
        desc: "Open the email and click the download link. Save the files to Google Drive or your desktop so they're easy to find.",
      },
      {
        number: "02",
        title: "Start with the budget template",
        desc: "Open the zero-based budget first. Follow the setup guide on tab 1 — it takes about 20 minutes and you'll finish knowing exactly where every dollar goes.",
      },
      {
        number: "03",
        title: "Add your debt to the planner",
        desc: "Once your budget is set, open the debt payoff planner. Enter your balances and watch the payoff date appear — it's eye-opening every time.",
      },
    ],
  },
  call: {
    eyebrow: "See you soon!",
    headline: "You're on your way!",
    message:
      "Your call is confirmed — check your inbox for a calendar invite with the video call link. I'm looking forward to learning about your goals and helping you map out your next steps.",
    steps: [
      {
        number: "01",
        title: "Watch for the calendar invite",
        desc: "A confirmation email with the video call link is headed to your inbox. Add it to your calendar now so you don't forget.",
      },
      {
        number: "02",
        title: "Prepare one number",
        desc: "Before our call, jot down roughly what comes in each month and what your biggest money stress is right now. That's all you need — no spreadsheets required.",
      },
      {
        number: "03",
        title: "Come with questions",
        desc: "This is your time. Bring anything you've been confused or worried about. There are no silly questions and zero judgment — just honest, practical guidance.",
      },
    ],
  },
};

// ─── Social icons ─────────────────────────────────────────────────────────────

const socialLinks = [
  {
    label: "YouTube",
    href: SOCIAL_LINKS.youtube,
    icon: (
      <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
        <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
      </svg>
    ),
  },
  {
    label: "Instagram",
    href: SOCIAL_LINKS.instagram,
    icon: (
      <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
        <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" />
      </svg>
    ),
  },
  {
    label: "TikTok",
    href: "#",
    icon: (
      <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
        <path d="M19.59 6.69a4.83 4.83 0 01-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 01-2.88 2.5 2.89 2.89 0 01-2.89-2.89 2.89 2.89 0 012.89-2.89c.28 0 .54.04.79.1V9.01a6.32 6.32 0 00-.79-.05 6.34 6.34 0 00-6.34 6.34 6.34 6.34 0 006.34 6.34 6.34 6.34 0 006.33-6.34V8.69a8.18 8.18 0 004.78 1.52V6.79a4.85 4.85 0 01-1.01-.1z" />
      </svg>
    ),
  },
];

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function ThankYou({
  searchParams,
}: {
  searchParams: Promise<{ type?: string }>;
}) {
  const { type } = await searchParams;
  const variant = type === "call" ? variants.call : variants.kit;
  const posts = await getRecentPosts();

  return (
    <div className="min-h-screen flex flex-col bg-white">

      {/* ── Logo bar ── */}
      <div className="bg-brand-green py-4 px-4 text-center">
        <Link
          href="/"
          className="text-lg font-bold text-white tracking-tight hover:text-brand-gold transition-colors"
        >
          Make It <span className="text-brand-gold">Compound</span>
        </Link>
      </div>

      {/* ── Hero ── */}
      <section className="bg-brand-green text-white pt-16 pb-28 lg:pt-20 lg:pb-36 px-4 text-center">
        <div className="max-w-2xl mx-auto">
          {/* Checkmark */}
          <div className="w-16 h-16 rounded-full bg-brand-gold/20 flex items-center justify-center mx-auto mb-6">
            <svg className="w-8 h-8 text-brand-gold" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>
          </div>

          <span className="inline-block text-brand-gold font-bold text-xs uppercase tracking-widest mb-4">
            {variant.eyebrow}
          </span>
          <h1 className="text-4xl lg:text-5xl font-bold leading-tight mb-5">
            {variant.headline}
          </h1>
          <p className="text-white/75 text-lg leading-relaxed max-w-xl mx-auto">
            {variant.message}
          </p>
        </div>
      </section>

      {/* ── Steps ── */}
      <section className="px-4 -mt-10 pb-20">
        <div className="max-w-4xl mx-auto">
          <div className="bg-white rounded-3xl shadow-lg p-8 lg:p-12 grid grid-cols-1 md:grid-cols-3 gap-8 lg:gap-10">
            {variant.steps.map(({ number, title, desc }) => (
              <div key={number}>
                <span className="text-5xl font-bold text-stone-100 leading-none select-none block mb-4">
                  {number}
                </span>
                <h3 className="font-bold text-brand-black text-base mb-2">{title}</h3>
                <p className="text-slate-600 text-sm leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── While you wait ── */}
      <section className="bg-brand-cream py-16 lg:py-20 px-4">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-10">
            <p className="text-brand-gold font-bold text-xs uppercase tracking-widest mb-2">
              While You Wait
            </p>
            <h2 className="text-2xl lg:text-3xl font-bold text-brand-black">
              Start Learning Right Now
            </h2>
          </div>

          {posts.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {posts.map(({ _id, title, slug, excerpt }) => (
                <Link
                  key={_id}
                  href={`/blog/${slug.current}`}
                  className="group block bg-white rounded-2xl p-6 shadow-sm hover:shadow-md transition-shadow"
                >
                  <div className="w-8 h-1 bg-brand-gold rounded-full mb-4" />
                  <h3 className="font-bold text-brand-black text-sm leading-snug mb-2 group-hover:text-brand-green transition-colors">
                    {title}
                  </h3>
                  {excerpt && (
                    <p className="text-xs text-slate-500 leading-relaxed line-clamp-2">
                      {excerpt}
                    </p>
                  )}
                  <span className="text-brand-green text-xs font-semibold mt-3 inline-block group-hover:text-brand-gold transition-colors">
                    Read article →
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            /* YouTube fallback when no blog posts exist yet */
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {[
                {
                  title: "How to Build Your First Zero-Based Budget",
                  duration: "12 min",
                },
                {
                  title: "The Debt Avalanche vs Snowball: Which Is Right for You?",
                  duration: "9 min",
                },
                {
                  title: "Investing 101: How to Start With Just $50/Month",
                  duration: "15 min",
                },
              ].map(({ title, duration }) => (
                <a
                  key={title}
                  href={SOCIAL_LINKS.youtube}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group block bg-white rounded-2xl p-6 shadow-sm hover:shadow-md transition-shadow"
                >
                  <div className="w-8 h-8 rounded-lg bg-brand-green-light text-brand-green flex items-center justify-center mb-4">
                    <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                      <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
                    </svg>
                  </div>
                  <h3 className="font-bold text-brand-black text-sm leading-snug mb-1 group-hover:text-brand-green transition-colors">
                    {title}
                  </h3>
                  <span className="text-xs text-slate-400">{duration}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ── Follow on social ── */}
      <section className="bg-brand-green py-14 px-4 text-center">
        <div className="max-w-lg mx-auto">
          <p className="text-brand-gold font-bold text-xs uppercase tracking-widest mb-3">
            Stay connected
          </p>
          <h2 className="text-2xl font-bold text-white mb-2">
            Follow for Weekly Money Tips
          </h2>
          <p className="text-white/70 text-sm mb-8">
            Quick wins, real talk, and practical steps — across all platforms.
          </p>
          <div className="flex items-center justify-center gap-4">
            {socialLinks.map(({ label, href, icon }) => (
              <a
                key={label}
                href={href}
                aria-label={label}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 bg-white/10 hover:bg-white/20 text-white px-5 py-2.5 rounded-xl text-sm font-semibold transition-colors"
              >
                {icon}
                {label}
              </a>
            ))}
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="bg-white border-t border-stone-100 py-6 px-4 text-center">
        <div className="flex flex-col sm:flex-row items-center justify-center gap-4 text-xs text-slate-400">
          <Link href="/" className="hover:text-brand-green transition-colors">
            © {new Date().getFullYear()} Make It Compound
          </Link>
          <span className="hidden sm:inline">·</span>
          <Link href="/blog" className="hover:text-brand-green transition-colors">
            Blog
          </Link>
          <span className="hidden sm:inline">·</span>
          <Link href="/work-with-me" className="hover:text-brand-green transition-colors">
            Work With Me
          </Link>
          <span className="hidden sm:inline">·</span>
          <Link href="/free-budget-kit" className="hover:text-brand-green transition-colors">
            Free Kit
          </Link>
        </div>
      </footer>

    </div>
  );
}
