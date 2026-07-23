import type { Metadata } from "next";
import Link from "next/link";
import Heading from "@/components/ui/Heading";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Security & Trust",
  description:
    "How Compound protects financial data: AES-256-GCM encryption, per-user data isolation, magic-link auth, audit logging, and SOC 2-certified infrastructure.",
  alternates: { canonical: "/security" },
  openGraph: { url: `${SITE_URL}/security` },
};

export const revalidate = 3600;

const LAST_UPDATED = "June 16, 2026";
const SECURITY_EMAIL = "security@makeitcompound.com";

interface Pillar {
  title: string;
  body: string;
}

const PILLARS: Pillar[] = [
  {
    title: "Field-Level Encryption",
    body: "Bank access tokens, Plaid item identifiers, account masks, and coach-private session notes are encrypted with AES-256-GCM at the application layer before they are ever written to storage — on top of encryption in transit (TLS) and at rest. Decrypted values are never logged or returned raw to the browser.",
  },
  {
    title: "Per-User Data Isolation",
    body: "Every query that touches financial data is scoped to a single user id taken from the server-verified session — never from a URL or request body. A request that tries to read another user's records returns a 404 and is recorded as an anomaly.",
  },
  {
    title: "Magic-Link Authentication",
    body: "No passwords to phish or reuse. Sign-in is by magic link, with refresh-token rotation, sliding idle timeouts, and a hard session lifetime cap. Optional TOTP-based MFA is supported.",
  },
  {
    title: "Read-Only Coach Access",
    body: "A connected coach can read a client's financial data but can never move money or edit it. Access is opt-in, granted by the client, and revocable by the client in one click. Coaching tools like notes and goal proposals are additive and never overwrite client data.",
  },
  {
    title: "Audit Logging & a Client-Visible Access Log",
    body: "Sensitive events — sign-in, financial-data access, bank connect/disconnect, settings changes, account deletion — are written to an append-only audit log. Separately, every time a coach views a client's data it is recorded in a transparency log the client can read themselves.",
  },
  {
    title: "Least-Data by Design",
    body: "We request only the Plaid products a feature actually needs and store only the fields we use — no hoarding of raw bank responses. Card numbers are handled entirely by Paddle and never touch our servers.",
  },
];

interface Provider {
  name: string;
  role: string;
  certs: string;
}

const PROVIDERS: Provider[] = [
  { name: "Cloudflare", role: "Hosting, Edge Network, and Primary Encrypted Storage", certs: "SOC 2 Type II, ISO 27001, PCI DSS" },
  { name: "Supabase",   role: "Authentication & Identity",                            certs: "SOC 2 Type II" },
  { name: "Plaid",      role: "Bank Connectivity & Transaction Data",                 certs: "SOC 2 Type II, ISO 27001" },
  { name: "Paddle",     role: "Merchant of Record, Subscription Billing & Payments",  certs: "PCI DSS Level 1, SOC 2" },
];

export default function SecurityPage() {
  return (
    <div className="bg-brand-cream min-h-screen">
      {/* Header */}
      <section className="bg-gradient-deep-evergreen text-paper">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16 lg:py-20 text-center">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Security &amp; Trust</p>
          <h1 className="text-4xl lg:text-5xl font-bold leading-tight">Your Clients&apos; Data, Treated Like Our Own.</h1>
          <p className="mt-5 text-lg text-white/90 max-w-2xl mx-auto leading-relaxed">
            Compound handles real bank data for coaches and the families they work with. Here&apos;s exactly how we protect it —
            in plain language, so you can put it in front of a client or a compliance reviewer.
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-14 lg:py-16">
        {/* Pillars */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {PILLARS.map((p) => (
            <div key={p.title} className="bg-white rounded-2xl p-6 shadow-sm">
              <h2 className="text-lg font-bold text-brand-black mb-2">{p.title}</h2>
              <p className="text-sm text-gray-600 leading-relaxed">{p.body}</p>
            </div>
          ))}
        </div>

        {/* Infrastructure */}
        <section className="mt-12 bg-white rounded-2xl p-8 shadow-sm">
          <Heading level={3} as="h2" className="mb-2">Built on Certified Infrastructure</Heading>
          <p className="text-sm text-gray-600 leading-relaxed mb-6">
            We don&apos;t run our own data centres. Compound is built on a small set of providers whose security
            programs are independently audited. Their current certifications are summarised below; the full,
            up-to-date list of every provider that touches data is on our{" "}
            <Link href="/subprocessors" className="text-brand-green hover:underline">sub-processors page</Link>.
          </p>
          <div className="overflow-x-auto rounded-xl border border-stone-200">
            <table className="w-full text-sm text-left">
              <thead className="bg-brand-green-light text-brand-black">
                <tr>
                  {["Provider", "Role", "Certifications"].map((h) => (
                    <th key={h} className="px-4 py-3 font-semibold text-xs uppercase tracking-wider whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {PROVIDERS.map((p) => (
                  <tr key={p.name} className="bg-white align-top">
                    <td className="px-4 py-3 font-medium text-brand-black whitespace-nowrap">{p.name}</td>
                    <td className="px-4 py-3 text-gray-600 min-w-[200px]">{p.role}</td>
                    <td className="px-4 py-3 text-gray-500 min-w-[180px]">{p.certs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-400 mt-4">
            Certification names refer to each provider&apos;s own audited programs. Make It Compound inherits
            these controls but does not itself claim them unless stated.
          </p>
        </section>

        {/* Retention & deletion */}
        <section className="mt-8 bg-white rounded-2xl p-8 shadow-sm">
          <Heading level={3} as="h2" className="mb-3">Data Retention &amp; Deletion</Heading>
          <ul className="space-y-2.5 text-sm text-gray-600 leading-relaxed list-disc pl-5">
            <li>Clients own their data. They can export it any time and delete their account self-serve, which permanently erases their records after a short grace period.</li>
            <li>When a bank is disconnected or a subscription is cancelled, the associated Plaid access tokens are revoked.</li>
            <li>Audit logs are retained for 90 days; financial transaction history is kept on a defined hot-window and archival schedule. See the <Link href="/privacy" className="text-brand-green hover:underline">Privacy Policy</Link> for specifics.</li>
            <li>A coach can read a client&apos;s data only while an active connection exists. The moment a client disconnects, coach access ends.</li>
          </ul>
        </section>

        {/* For business customers */}
        <section className="mt-8 bg-brand-green-light rounded-2xl p-8">
          <Heading level={3} as="h2" className="mb-3">For Coaches &amp; Business Customers</Heading>
          <p className="text-sm text-gray-700 leading-relaxed mb-4">
            When you connect clients to your dashboard, you act as the controller of their personal data and
            Make It Compound acts as your processor. We offer a Data Processing Agreement that sets out each
            party&apos;s obligations, our security measures, sub-processor list, and breach-notification commitments.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/dpa" className="inline-block px-5 py-2.5 rounded-xl bg-brand-green dark:bg-pine-deep text-white text-sm font-bold hover:bg-brand-green/85">
              Read the Data Processing Agreement →
            </Link>
            <a href={`mailto:${SECURITY_EMAIL}`} className="inline-block px-5 py-2.5 rounded-xl bg-white text-brand-black text-sm font-bold hover:bg-stone-50">
              Request a Signed Copy
            </a>
          </div>
        </section>

        {/* Responsible Disclosure */}
        <section className="mt-8 bg-white rounded-2xl p-8 shadow-sm">
          <Heading level={3} as="h2" className="mb-3">Responsible Disclosure</Heading>
          <p className="text-sm text-gray-600 leading-relaxed">
            Found a vulnerability? We want to hear about it. Email{" "}
            <a href={`mailto:${SECURITY_EMAIL}`} className="text-brand-green hover:underline">{SECURITY_EMAIL}</a>{" "}
            with details and steps to reproduce. We&apos;ll acknowledge your report, keep you updated, and won&apos;t
            pursue action against good-faith research that respects our users&apos; privacy and data.
          </p>
        </section>

        <p className="text-xs text-gray-400 mt-10 text-center">Last updated: {LAST_UPDATED}</p>
      </div>
    </div>
  );
}
