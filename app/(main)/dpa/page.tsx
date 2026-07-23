import type { Metadata } from "next";
import Link from "next/link";
import Alert from "@/components/ui/Alert";
import Heading from "@/components/ui/Heading";
import TextLink from "@/components/ui/TextLink";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Data Processing Agreement",
  description:
    "The DPA between Make It Compound and coaches: processing roles, security measures, sub-processors, breach notification, and data-subject rights.",
  alternates: { canonical: "/dpa" },
  openGraph: { url: `${SITE_URL}/dpa` },
};

export const revalidate = 3600;

const LAST_UPDATED = "June 3, 2026";
const CONTACT_EMAIL = "privacy@makeitcompound.com";

export default function DpaPage() {
  return (
    <div className="bg-brand-cream min-h-screen">
      <div className="bg-white border-b border-stone-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <TextLink href="/security" className="text-sm mb-4 inline-block">
            ← Security &amp; Trust
          </TextLink>
          <Heading level={1}>Data Processing Agreement</Heading>
          <p className="text-gray-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">
            <Alert variant="warning" title="Note" className="not-prose">
              This DPA forms part of the{" "}
              <Link href="/terms" className="underline">Terms &amp; Conditions</Link>{" "}
              and applies whenever you, as a coach, connect a client to your Compound dashboard. A counter-signed
              copy is available on request at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`} className="underline">{CONTACT_EMAIL}</a>.
              {" "}This document is provided for transparency and should be reviewed by your own legal counsel before
              you rely on it for a specific compliance obligation.
            </Alert>

            <h2>1. Roles of the Parties</h2>
            <p>
              For personal data relating to clients you invite and connect to your dashboard
              (&ldquo;Client Personal Data&rdquo;), <strong>you (the Coach) act as the data controller</strong> and{" "}
              <strong>Make It Compound acts as a data processor</strong> processing that data on your documented
              instructions. For Make It Compound&apos;s own platform operations (account creation, billing, security),
              Make It Compound acts as an independent controller as described in the{" "}
              <Link href="/privacy">Privacy Policy</Link>.
            </p>

            <h2>2. Subject Matter, Duration, Nature &amp; Purpose</h2>
            <ul>
              <li><strong>Subject matter:</strong> Make It Compound&apos;s provision of the Compound for Coaches platform.</li>
              <li><strong>Duration:</strong> For as long as an active coach–client connection exists and you maintain an account, plus any retention period required by law.</li>
              <li><strong>Nature &amp; purpose:</strong> Hosting, displaying (read-only to you), storing, and securing Client Personal Data so you can deliver financial-coaching services to that client.</li>
            </ul>

            <h2>3. Categories of Data Subjects &amp; Personal Data</h2>
            <ul>
              <li><strong>Data subjects:</strong> Your clients who accept a connection and use Compound.</li>
              <li>
                <strong>Personal data:</strong> Identity and contact data (name, email); financial-account
                metadata, balances, and transactions retrieved via Plaid; budgets, goals, and savings data;
                and coaching interaction records (notes, action items, messages). No special-category data is
                requested. Bank credentials are never seen by Make It Compound — only tokenised access via Plaid,
                encrypted at rest.
              </li>
            </ul>

            <h2>4. Processor Obligations</h2>
            <p>Make It Compound will:</p>
            <ul>
              <li>Process Client Personal Data only on your documented instructions, including the operation of the platform as configured, unless required by law.</li>
              <li>Ensure personnel authorised to process data are bound by confidentiality.</li>
              <li>Implement the technical and organisational security measures described in Section 6.</li>
              <li>Assist you, taking into account the nature of processing, in responding to data-subject requests and in meeting your security, breach-notification, and impact-assessment obligations.</li>
              <li>At your choice, delete or return Client Personal Data at the end of the engagement, subject to legal retention requirements.</li>
              <li>Make available the information necessary to demonstrate compliance and allow for reasonable audits (see Section 8).</li>
            </ul>

            <h2>5. Sub-Processors</h2>
            <p>
              You provide general authorisation for Make It Compound to engage the sub-processors listed on our{" "}
              <Link href="/subprocessors">sub-processors page</Link>, each bound by data-protection terms no less
              protective than this DPA. We will give notice of any intended addition or replacement of a
              sub-processor and give you the opportunity to object on reasonable data-protection grounds. Business
              customers may request advance-notice updates at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            <h2>6. Security Measures</h2>
            <p>
              Make It Compound maintains the measures summarised on our{" "}
              <Link href="/security">Security &amp; Trust page</Link>, including: AES-256-GCM field-level
              encryption of sensitive values before storage; encryption in transit and at rest; per-user data
              isolation enforced on every query from the server-verified session; magic-link authentication with
              session lifetime caps and optional MFA; append-only audit logging plus a client-visible coach-access
              transparency log; least-data collection; and hosting on independently audited infrastructure.
            </p>

            <h2>7. Personal Data Breaches</h2>
            <p>
              Make It Compound will notify you without undue delay after becoming aware of a personal-data breach
              affecting Client Personal Data, with the information reasonably available to help you meet your own
              notification obligations.
            </p>

            <h2>8. Audits</h2>
            <p>
              On reasonable prior written request, and no more than once per year (unless required by a supervisory
              authority or following a breach), Make It Compound will provide information reasonably necessary to
              demonstrate compliance with this DPA, which may include third-party audit reports of our
              sub-processors in lieu of on-site audits.
            </p>

            <h2>9. International Transfers</h2>
            <p>
              Client Personal Data is processed primarily in the United States by the providers listed on the
              sub-processors page. Where required, transfers are made under an appropriate transfer mechanism
              (such as Standard Contractual Clauses) maintained by the relevant sub-processor.
            </p>

            <h2>10. Return &amp; Deletion</h2>
            <p>
              On termination of a coach–client connection, your dashboard access to that client&apos;s data ends
              immediately. The client retains their own account and data. On termination of your coach account,
              or on your written request, Make It Compound will delete or return Client Personal Data within a
              reasonable period, subject to legal retention requirements. Clients may independently export or
              delete their own data at any time.
            </p>

            <h2>11. Liability &amp; Precedence</h2>
            <p>
              This DPA is incorporated into and subject to the{" "}
              <Link href="/terms">Terms &amp; Conditions</Link>. In the event of a conflict between this DPA and
              the Terms regarding the processing of Client Personal Data, this DPA controls. Each party&apos;s
              liability remains subject to the limitations set out in the Terms.
            </p>

            <h2>12. Contact</h2>
            <p>
              <strong>Make It Compound</strong><br />
              Data protection enquiries: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a><br />
              Security reports: <a href="mailto:security@makeitcompound.com">security@makeitcompound.com</a>
            </p>
          </div>
        </div>

        <div className="mt-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-gray-500">
          <Link href="/security" className="hover:text-brand-green transition-colors">← Security &amp; Trust</Link>
          <div className="flex gap-5">
            <Link href="/privacy" className="hover:text-brand-green transition-colors">Privacy Policy</Link>
            <Link href="/subprocessors" className="hover:text-brand-green transition-colors">Sub-processors</Link>
            <Link href="/terms" className="hover:text-brand-green transition-colors">Terms</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
