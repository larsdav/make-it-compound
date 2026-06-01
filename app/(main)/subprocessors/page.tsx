import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/subprocessors" },
  title: "Sub-processors",
  description:
    "The third-party service providers (sub-processors) Make It Compound uses to operate Compound, what each processes, and where.",
};

const LAST_UPDATED = "June 1, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";

interface Subprocessor {
  name: string;
  href: string;
  purpose: string;
  data: string;
  location: string;
}

// Keep this list in sync with the bindings + SDKs actually wired in the app.
// Adding a vendor that touches customer data → add a row here AND complete a
// vendor security review (see SECURITY.md / the vendor risk register).
const subprocessors: Subprocessor[] = [
  {
    name: "Cloudflare, Inc.",
    href: "https://www.cloudflare.com/trust-hub/",
    purpose: "Application hosting, edge network, CDN, WAF/DDoS, and primary data storage (Workers, D1, R2, KV, Queues, Vectorize, Workers AI).",
    data: "All application data at rest (encrypted financial fields, account metadata), request metadata, IP addresses.",
    location: "United States / global edge",
  },
  {
    name: "Supabase, Inc.",
    href: "https://supabase.com/security",
    purpose: "Authentication and identity (magic-link sign-in, session/JWT issuance, MFA).",
    data: "Email address, authentication identifiers, session metadata.",
    location: "United States",
  },
  {
    name: "Plaid Inc.",
    href: "https://plaid.com/legal/",
    purpose: "Bank account connectivity and transaction data retrieval.",
    data: "Bank account connections, balances, and transactions (via tokens encrypted at rest before storage).",
    location: "United States",
  },
  {
    name: "Stripe, Inc.",
    href: "https://stripe.com/privacy",
    purpose: "Subscription billing and payment processing (consumer and coach plans).",
    data: "Billing email, payment-method and subscription metadata. Card numbers are handled by Stripe and never touch our servers.",
    location: "United States",
  },
  {
    name: "Resend (Plus Five Five, Inc.)",
    href: "https://resend.com/legal/privacy-policy",
    purpose: "Transactional email delivery (sign-in, billing, bank, and security notifications).",
    data: "Recipient email address, email content, delivery/engagement events.",
    location: "United States",
  },
  {
    name: "Sanity AS",
    href: "https://www.sanity.io/legal/privacy",
    purpose: "Content management for marketing/blog content.",
    data: "Published marketing content only — no customer financial data.",
    location: "United States / EU",
  },
  {
    name: "Kit (formerly ConvertKit)",
    href: "https://kit.com/privacy",
    purpose: "Newsletter and product-update email (opt-in marketing only).",
    data: "Email address and subscription preferences for users who opt in.",
    location: "United States",
  },
  {
    name: "Google LLC (Google Analytics)",
    href: "https://policies.google.com/privacy",
    purpose: "Aggregate website analytics on the marketing site.",
    data: "Anonymous/aggregate usage data, cookie identifiers (marketing site only — see Cookie Policy).",
    location: "United States",
  },
  {
    name: "Calendly LLC",
    href: "https://calendly.com/privacy",
    purpose: "Embedded scheduling for coach intro calls.",
    data: "Name, email, and scheduling details for users who book a call.",
    location: "United States",
  },
];

export default function Subprocessors() {
  return (
    <div className="bg-brand-cream min-h-screen">
      {/* ── Slim header ── */}
      <div className="bg-white border-b border-stone-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <Link
            href="/"
            className="text-brand-green text-sm font-medium hover:text-brand-gold transition-colors mb-4 inline-block"
          >
            ← Make It Compound
          </Link>
          <h1 className="text-3xl font-bold text-brand-black">Sub-processors</h1>
          <p className="text-slate-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">
            <h2>What this page is</h2>
            <p>
              To operate Compound we rely on a small set of trusted third-party
              service providers (&ldquo;sub-processors&rdquo;) that may process
              personal or financial data on our behalf. We publish the current
              list here for transparency and to support our customers&apos; own
              compliance reviews. Each provider is bound by a data-processing
              agreement and is selected for its security posture.
            </p>
            <p>
              Financial data is encrypted in transit and at rest. Sensitive
              fields (bank access tokens, account identifiers) are additionally
              encrypted at the application layer before storage. See our{" "}
              <Link href="/privacy">Privacy Policy</Link> for how we handle
              personal data overall.
            </p>

            <h2>Current sub-processors</h2>
          </div>

          {/* Sub-processor table — outside prose to control overflow */}
          <div className="mt-6 mb-8 overflow-x-auto rounded-xl border border-stone-200">
            <table className="w-full text-sm text-left">
              <thead className="bg-brand-green-light text-brand-black">
                <tr>
                  {["Provider", "Purpose", "Data processed", "Location"].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 font-semibold text-xs uppercase tracking-wider whitespace-nowrap"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {subprocessors.map(({ name, href, purpose, data, location }) => (
                  <tr key={name} className="bg-white align-top">
                    <td className="px-4 py-3 text-brand-black font-medium min-w-[160px]">
                      <a href={href} target="_blank" rel="noopener noreferrer"
                         className="text-brand-green hover:underline">
                        {name}
                      </a>
                    </td>
                    <td className="px-4 py-3 text-slate-600 min-w-[220px]">{purpose}</td>
                    <td className="px-4 py-3 text-slate-600 min-w-[220px]">{data}</td>
                    <td className="px-4 py-3 text-slate-500 whitespace-nowrap">{location}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">
            <h2>Changes &amp; notice</h2>
            <p>
              We update this list when we add, remove, or materially change a
              sub-processor. The &ldquo;Last updated&rdquo; date above reflects
              the most recent change. Business customers who require advance
              notice of sub-processor changes can request it by emailing{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            <h2>Contact</h2>
            <p>
              <strong>Make It Compound</strong>
              <br />
              Email: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
              <br />
              Website: <a href="https://makeitcompound.com">makeitcompound.com</a>
            </p>
          </div>
        </div>

        {/* Bottom nav */}
        <div className="mt-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-slate-500">
          <Link href="/" className="hover:text-brand-green transition-colors">
            ← Back to Make It Compound
          </Link>
          <div className="flex gap-5">
            <Link href="/privacy" className="hover:text-brand-green transition-colors">
              Privacy Policy
            </Link>
            <Link href="/cookies" className="hover:text-brand-green transition-colors">
              Cookies
            </Link>
            <Link href="/terms" className="hover:text-brand-green transition-colors">
              Terms
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
