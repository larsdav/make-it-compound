import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import ToolkitSignupForm from "@/components/marketing/ToolkitSignupForm";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Free Coach Onboarding Kit",
  description:
    "A free onboarding kit for financial coaches: a 20-question client intake questionnaire, a 60-minute first-session agenda, and a budget-method fit quiz.",
  alternates: { canonical: "/coaches/toolkit" },
  openGraph: { url: `${SITE_URL}/coaches/toolkit` },
};

/**
 * /coaches/toolkit — lead-magnet landing page for financial coaches
 * ("The Financial Coach's Client Onboarding Kit", growth). Captures
 * name + email into the Resend marketing audience (audience="coach",
 * signup_source="coach-toolkit") via the shared /api/subscribe route, then
 * links straight to the ungated kit page (/coaches/toolkit/kit). Soft gate by
 * design — capture is the point, not DRM. Marketing zone: light-only styling,
 * brand tokens only.
 */

const KIT_CONTENTS = [
  {
    title: "Client Intake Questionnaire",
    body: "20 questions covering money history, income shape, debts, stress points, goals, and what they've already tried — so your first session starts with real context, not small talk.",
  },
  {
    title: "First-Session Agenda",
    body: "A 60-minute structure that builds rapport, reviews the intake, lands one quick win, picks a budgeting approach together, and ends with homework and a meeting cadence.",
  },
  {
    title: "Budget-Method Fit Quiz",
    body: "8 questions with a simple scoring key that maps a client to envelope, zero-based, 50/30/20, or pay-yourself-first budgeting — matched to their temperament, not yours.",
  },
] as const;

const AUDIENCE = [
  "AFC® counselors and candidates building a private practice",
  "Ramsey-trained coaches running their own client roster",
  "Independent money coaches, pastors, and nonprofit counselors",
] as const;

export default function CoachToolkitPage() {
  return (
    <>
      <PageHero
        eyebrow="Free for coaches"
        headline="The Financial Coach's Client Onboarding Kit"
        subtitle="Everything you need to take a brand-new client from first email to a working budget: a real intake questionnaire, a 60-minute first-session agenda, and a quiz that matches each client to the budgeting method they'll actually stick with."
      />

      {/* ── What's inside + capture form ── */}
      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-start">
            <div>
              <p className="text-brand-green font-semibold text-sm uppercase tracking-wider mb-3">
                What&apos;s inside
              </p>
              <h2 className="text-3xl font-bold text-brand-black leading-tight mb-8">
                Three tools, one smooth first month
              </h2>
              <div className="space-y-6">
                {KIT_CONTENTS.map((item, i) => (
                  <div key={item.title} className="flex gap-4">
                    <div className="shrink-0 w-9 h-9 rounded-full bg-brand-green-light text-brand-green flex items-center justify-center font-bold">
                      {i + 1}
                    </div>
                    <div>
                      <p className="font-bold text-brand-black mb-1">{item.title}</p>
                      <p className="text-sm text-gray-600 leading-relaxed">{item.body}</p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-10">
                <p className="font-semibold text-brand-black mb-3">Built for:</p>
                <ul className="space-y-2">
                  {AUDIENCE.map((line) => (
                    <li key={line} className="flex gap-2.5 text-sm text-gray-600 leading-relaxed">
                      <span className="text-brand-green font-bold" aria-hidden>
                        ✓
                      </span>
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="bg-white rounded-2xl shadow-sm p-8 lg:sticky lg:top-24">
              <h3 className="text-xl font-bold text-brand-black mb-2">
                Get the kit — free
              </h3>
              <p className="text-sm text-gray-600 leading-relaxed mb-6">
                Methodology-neutral and yours to print, adapt, and reuse with every client.
                Tell us where to send it and it&apos;s yours immediately.
              </p>
              <ToolkitSignupForm />
            </div>
          </div>
        </div>
      </section>

      {/* ── Why it works ── */}
      <section className="bg-white py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <h2 className="text-3xl font-bold text-brand-black leading-tight mb-4">
            The first session decides whether a client stays
          </h2>
          <p className="text-gray-600 leading-relaxed">
            Most coaching relationships are won or lost in the first 60 minutes. Clients who
            leave session one with a quick win, a budgeting method that fits their
            temperament, and clear homework come back. Clients who leave with a lecture
            don&apos;t. This kit turns your onboarding into a repeatable system — no matter
            which methodology you coach.
          </p>
        </div>
      </section>

      {/* ── Product tie-in: Compound for Coaches ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            When you&apos;re ready for more than paper
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Run the Whole Workflow in Compound for Coaches
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-4">
            See your clients&apos; real numbers — live, read-only, fully logged — instead of
            waiting for screenshots. Every plan includes <strong className="text-white">sponsored
            client seats</strong>, so your clients never see a bill, and white-label branding
            puts your name and logo on their experience.
          </p>
          <p className="text-white/60 text-sm leading-relaxed mb-8">
            Whatever you coach — envelope, zero-based, 50/30/20, pay-yourself-first, or the
            Plan Ahead Method — Compound tracks it against real transactions.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/coaches/apply"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Apply as a Coach
            </Link>
            <Link
              href="/coaches"
              className="inline-flex items-center justify-center border-2 border-white text-white font-semibold px-8 py-4 rounded-2xl hover:bg-white hover:text-brand-green transition-colors text-sm"
            >
              Explore the Coach Directory
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
