import type { Metadata } from "next";
import ApplyForm from "./ApplyForm";
import TextLink from "@/components/ui/TextLink";
import { signupsEnabled } from "@/lib/signups";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Apply to Coach on Compound",
  description: "Apply to join Compound for Coaches — a live, read-only view of every client's budget and transactions. We review every application within 2 business days.",
  alternates: { canonical: "/coaches/apply" },
  openGraph: { url: `${SITE_URL}/coaches/apply` },
};

// ISR so the signupsEnabled() branch below re-evaluates in the worker (where
// SIGNUPS_ENABLED actually exists) instead of baking the build-time value
// forever. Bounds the SIGNUPS_ENABLED kill-switch's UI lag on this page to
// ≤1h; server-side enforcement in actions.ts stays immediate regardless.
export const revalidate = 3600;

export default function CoachApplyPage() {
  // Pre-launch: coach applications are closed. Show a "coming soon" state.
  if (!signupsEnabled()) {
    return (
      <section className="bg-brand-cream">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-20 lg:py-28 text-center">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
            Compound for Coaches
          </p>
          <h1 className="text-3xl lg:text-5xl font-bold text-brand-black leading-tight">
            Applications open soon
          </h1>
          <p className="mt-4 text-base text-gray-600 leading-relaxed max-w-xl mx-auto">
            We&apos;re finishing launch preparations and aren&apos;t accepting new
            coach applications just yet. Check back shortly — we&apos;d love to have you.
          </p>
          <TextLink href="/for-coaches" className="mt-8 inline-block">
            See what Compound offers coaches →
          </TextLink>
        </div>
      </section>
    );
  }
  // Marketing pages on this site are light-only — they force their own
  // background instead of inheriting the body's `dark:bg-ink-900`. Match
  // that so /coaches/apply renders identically to /contact, /about, etc
  // for users whose OS prefers dark mode.
  return (
    <section className="bg-brand-cream">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-24">
        <header className="mb-10">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Compound for Coaches</p>
          <h1 className="text-3xl lg:text-5xl font-bold text-brand-black leading-tight">Apply to Join</h1>
          <p className="mt-4 text-base text-gray-600 leading-relaxed">
            Tell us about your practice and agree to the Coach Agreement. No certification required —
            financial coaching is an unregulated title and coaches at every stage are welcome. We
            review every application within 2 business days, then you&apos;ll get 34 days free to
            explore the platform with real clients.
          </p>
        </header>
        <ApplyForm />
      </div>
    </section>
  );
}
