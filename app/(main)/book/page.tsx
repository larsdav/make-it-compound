import type { Metadata } from "next";
import Script from "next/script";
import PageHero from "@/components/layout/PageHero";

export const metadata: Metadata = {
  alternates: { canonical: "/book" },
  title: "Book a Free Call",
  description:
    "Book a free 30-minute discovery call with a certified financial coach. No pressure, no pitch — just clarity on where you stand and your best next step.",
};

const CALENDLY_URL =
  process.env.NEXT_PUBLIC_CALENDLY_URL ?? "https://calendly.com/david-larsen-makeitcompound";

const trustSignals = [
  {
    label: "Free discovery call",
    desc: "No cost, no obligation — this call is entirely about you.",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
  {
    label: "30 minutes",
    desc: "Focused and efficient — we cover what matters most.",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
  {
    label: "No pressure",
    desc: "Whether you hire me or not, you'll leave with real clarity.",
    icon: (
      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.5}
          d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
        />
      </svg>
    ),
  },
];

export default function Book() {
  return (
    <>
      {/* ── Hero ── */}
      <PageHero
        eyebrow="Book a Call"
        headline="Let's Talk About Your Money"
        subtitle="This is a free, 30-minute conversation — no pitch, no pressure. Just an honest look at where you are, where you want to go, and what it would take to get there."
        align="center"
      />

      {/* ── Booking section ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">

          {/* Calendly inline embed (with loading placeholder Calendly replaces on hydrate) */}
          <div className="rounded-2xl overflow-hidden shadow-sm border border-stone-100">
            <div
              className="calendly-inline-widget"
              data-url={CALENDLY_URL}
              style={{ minWidth: "100%", height: "700px" }}
            >
              <div className="w-full h-full flex flex-col items-center justify-center bg-brand-cream gap-4">
                <svg
                  className="animate-spin w-8 h-8 text-brand-green"
                  fill="none"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                  />
                </svg>
                <p className="text-sm text-slate-500">Loading available times…</p>
              </div>
            </div>
          </div>
          <noscript>
            <p className="mt-4 text-center text-sm text-slate-500">
              JavaScript is required to load the booking calendar.{" "}
              <a
                href={CALENDLY_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-green underline"
              >
                Open the calendar directly →
              </a>
            </p>
          </noscript>

          {/* Trust signals */}
          <div className="mt-12 grid grid-cols-1 sm:grid-cols-3 gap-6">
            {trustSignals.map(({ label, desc, icon }) => (
              <div key={label} className="text-center">
                <div className="w-12 h-12 rounded-2xl bg-brand-green-light text-brand-green flex items-center justify-center mx-auto mb-3">
                  {icon}
                </div>
                <h3 className="font-bold text-brand-black mb-1 text-sm">{label}</h3>
                <p className="text-slate-500 text-sm leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>

        </div>
      </section>

      <Script
        src="https://assets.calendly.com/assets/external/widget.js"
        strategy="lazyOnload"
      />
    </>
  );
}
