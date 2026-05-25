import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/privacy" },
  title: "Privacy Policy",
  description:
    "How Make It Compound collects, uses, and protects your personal information — including financial data in the client portal.",
};

const LAST_UPDATED = "May 22, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";

export default function Privacy() {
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
          <h1 className="text-3xl font-bold text-brand-black">Privacy Policy</h1>
          <p className="text-slate-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">

            {/* 1. Introduction */}
            <h2>1. Introduction</h2>
            <p>
              Welcome to Make It Compound. We are a financial coaching and education
              business helping middle-income families take control of their money and
              build lasting wealth. This Privacy Policy explains how we collect, use,
              and protect information about you when you visit{" "}
              <a href="https://makeitcompound.com">makeitcompound.com</a>, use our
              client portal, or interact with our services.
            </p>
            <p>
              This policy covers <strong>three surfaces</strong>:
            </p>
            <ul>
              <li>The <strong>public marketing website</strong> (makeitcompound.com).</li>
              <li><strong>Compound</strong> — our consumer budgeting app at <code>/app</code>.</li>
              <li><strong>Compound for Coaches</strong> — our B2B platform at <code>/coach</code>,
                  through which subscribed financial coaches can view their connected clients&apos;
                  budgets to provide coaching support.</li>
            </ul>
            <p>
              Where practices differ between surfaces, we note that clearly. Section&nbsp;11
              below covers Compound for Coaches specifically — the coach←→client data
              relationship, what coaches can and cannot see, and how clients control
              that access.
            </p>
            <p>
              If you have questions about this policy, you can reach us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            {/* 2. Information We Collect */}
            <h2>2. Information We Collect</h2>

            <h3>Information you give us — public site</h3>
            <p>
              We collect information you voluntarily provide when you:
            </p>
            <ul>
              <li>
                <strong>Download a free resource</strong> — When you request the
                Family Budget Starter Kit or other lead magnets, we collect your
                first name and email address.
              </li>
              <li>
                <strong>Subscribe to our newsletter</strong> — We collect your
                email address and, optionally, your first name.
              </li>
              <li>
                <strong>Book a coaching call</strong> — When you schedule through
                Calendly, you provide your name, email address, and any information
                you choose to share in the booking form.
              </li>
              <li>
                <strong>Send us an email</strong> — We collect the content of your
                message and your email address.
              </li>
            </ul>

            <h3>Information you give us — client portal</h3>
            <p>
              Coaching clients who access the client portal may provide and store
              additional financial information, including:
            </p>
            <ul>
              <li>
                <strong>Account information</strong> — Bank account names, last-four
                digits of account numbers, account type, and account balances that
                you enter manually or that are imported via Plaid (see Section 5).
              </li>
              <li>
                <strong>Transaction data</strong> — Financial transactions imported
                via bank connection or uploaded by CSV, including merchant names,
                amounts, and dates.
              </li>
              <li>
                <strong>Budget and goal data</strong> — Monthly spending limits,
                savings goals, debt balances, and progress toward financial targets
                that you enter manually.
              </li>
              <li>
                <strong>Profile information</strong> — Your name, household size,
                and estimated monthly income that you provide during onboarding.
              </li>
            </ul>

            <h3>Information collected automatically</h3>
            <p>
              When you visit our site, we and our service providers may automatically
              collect:
            </p>
            <ul>
              <li>IP address and approximate geographic location</li>
              <li>Browser type and version</li>
              <li>Pages visited, time spent on each page, and navigation paths</li>
              <li>Referring website or search terms that brought you here</li>
              <li>Device type and operating system</li>
            </ul>
            <p>
              This information is collected via <strong>Google Analytics</strong> and{" "}
              <strong>Cloudflare Web Analytics</strong>. Cloudflare Web Analytics is
              privacy-friendly and does not use cookies or track individuals across
              sites. Google Analytics may use cookies — see the Cookies section below.
              Analytics tracking is limited to the public marketing site and does not
              apply inside the client portal.
            </p>

            <h3>Cookies</h3>
            <p>
              We use a small number of cookies to make the site work properly and to
              understand how visitors use it. Google Analytics sets cookies to
              distinguish users and track sessions. The client portal uses cookies
              managed by Supabase solely for authentication and session management —
              these are strictly necessary and contain no financial data. You can
              control cookies through your browser settings. For a full list, see our{" "}
              <Link href="/cookies">Cookie Policy</Link>.
            </p>

            {/* 3. How We Use Your Information */}
            <h2>3. How We Use Your Information</h2>
            <p>We use the information we collect to:</p>
            <ul>
              <li>Deliver the Family Budget Starter Kit and other free resources you requested</li>
              <li>Send our email newsletter with financial tips and updates (ConvertKit)</li>
              <li>Respond to your questions and inquiries</li>
              <li>Operate, maintain, and improve our services</li>
              <li>
                <strong>Client portal only:</strong> Power your personal financial
                dashboard — displaying account balances, transactions, budgets, goals,
                and financial health analytics visible only to you and your coach.
              </li>
              <li>
                <strong>Client portal only:</strong> Allow your coach to view and
                annotate your financial picture to provide personalized coaching guidance.
              </li>
            </ul>
            <p>
              <strong>We never sell your personal data — including financial data — to third parties.</strong>{" "}
              We do not share your information with advertisers or data brokers.
            </p>

            {/* 4. How We Store and Protect Your Data */}
            <h2>4. How We Store and Protect Your Data</h2>
            <p>
              Your data is stored across two platforms, each chosen for a
              specific purpose:
            </p>
            <ul>
              <li>
                <strong>Cloudflare D1 + R2</strong> (U.S. region) holds all
                financial data in the client portal — accounts, transactions,
                budgets, goals, debts, household membership, and coach
                connections. Cloudflare provides edge-level encryption in
                transit (TLS 1.3) and at rest, ISO 27001 + SOC 2 Type II
                compliance, and automated daily replication. Transaction
                history older than 24 months is archived to Cloudflare R2
                object storage and accessible on demand for the same user.
              </li>
              <li>
                <strong>Supabase Auth</strong> (U.S. region) handles
                authentication only — email-based sign-in, multi-factor
                authentication state, and session management. No financial
                data is stored in Supabase. Supabase Auth is SOC 2 Type II
                compliant and uses TLS 1.2+ in transit.
              </li>
            </ul>
            <p>
              <strong>Application-level protections:</strong>
            </p>
            <ul>
              <li>
                Every database query is scoped to the authenticated user&apos;s
                id, server-side, so one account cannot read another&apos;s data
                even if a request is tampered with.
              </li>
              <li>
                Sensitive values are encrypted at the application layer with
                AES-256-GCM before storage — including Plaid access tokens,
                coach-private session notes, and the last-four account
                masking digits.
              </li>
              <li>
                Multi-factor authentication is available to every user, with
                step-up re-verification required for destructive actions
                (account deletion, recovery-code regeneration, signing out
                all devices).
              </li>
              <li>
                Active sessions are visible to each user from settings and
                can be revoked individually.
              </li>
              <li>
                Bank account numbers are <strong>never stored in full</strong>.
                Only the last four digits are retained, and they are
                encrypted at the application level.
              </li>
            </ul>
            <p>
              Access to your financial data inside the portal is limited to:
            </p>
            <ul>
              <li>You, when you are signed in.</li>
              <li>
                Your connected coach, if any, with read-only access to your
                budget data only — never to coach-private session notes about
                you, and never to data of any other user&apos;s coach.
              </li>
              <li>
                The platform administrator, for support and compliance
                purposes. Every administrator access is logged in an
                append-only audit log you can review from your settings.
              </li>
              <li>
                Cloudflare and Supabase infrastructure personnel, subject to
                their own strict access controls and privacy commitments.
              </li>
            </ul>

            {/* 5. Plaid and Bank Connections */}
            <h2>5. Plaid and Bank Connections</h2>
            <p>
              When you choose to connect a bank account to the client portal, we use{" "}
              <strong>Plaid Technologies, Inc.</strong> to facilitate that connection.
              Plaid is a trusted financial data network used by thousands of financial
              applications.
            </p>
            <p>
              <strong>How it works:</strong> When you initiate a bank connection, a
              secure Plaid window opens in your browser. You log in to your bank
              directly through Plaid — your bank credentials are entered into Plaid&apos;s
              interface, never sent to or stored by Make It Compound. Plaid then
              provides us with a secure access token that allows us to retrieve account
              balances and transactions on your behalf.
            </p>
            <p>
              <strong>What Plaid shares with us:</strong>
            </p>
            <ul>
              <li>Account names and last-four digits of account numbers</li>
              <li>Account balances (current and available)</li>
              <li>Transaction history (merchant name, amount, date, category)</li>
              <li>Account type and institution name</li>
            </ul>
            <p>
              <strong>What Plaid does not share with us:</strong> Your full account
              numbers, routing numbers, Social Security number, or bank login credentials.
              We never see or store your bank username or password.
            </p>
            <p>
              Your use of Plaid is also governed by the{" "}
              <a
                href="https://plaid.com/legal/#end-user-privacy-policy"
                target="_blank"
                rel="noopener noreferrer"
              >
                Plaid Privacy Policy
              </a>
              . You can disconnect your bank accounts at any time from the Accounts
              page in the portal, which revokes our access token and stops further
              data retrieval. You can also manage app connections directly through{" "}
              <a
                href="https://my.plaid.com"
                target="_blank"
                rel="noopener noreferrer"
              >
                Plaid&apos;s consumer portal
              </a>
              .
            </p>
            <p>
              Plaid access tokens are stored encrypted in our database. We use Plaid
              solely to retrieve your financial data for display in your coaching
              portal — we do not use it for credit decisions, marketing profiling, or
              any purpose other than powering your personal financial dashboard.
            </p>

            {/* 6. Email Marketing */}
            <h2>6. Email Marketing</h2>
            <p>
              Our email newsletter is powered by{" "}
              <strong>ConvertKit</strong> (Kit). When you subscribe, your name and
              email address are stored in ConvertKit&apos;s system and governed by
              their privacy policy.
            </p>
            <p>
              You can <strong>unsubscribe at any time</strong> by clicking the
              unsubscribe link at the bottom of any email we send. We will never send
              you emails you did not opt in to receive. Client portal users receive
              system notifications only (e.g., magic link sign-in emails) — they are
              not added to marketing lists without separate opt-in.
            </p>

            {/* 7. Third-Party Services */}
            <h2>7. Third-Party Services</h2>
            <p>
              We use the following third-party services to operate Make It Compound.
              Each service collects and processes data according to its own privacy policy.
            </p>
            <ul>
              <li>
                <strong>Cloudflare</strong> — Hosting, content delivery, edge
                compute (Workers), database (D1), object storage (R2), and
                privacy-friendly analytics. The application code and all
                financial data live on Cloudflare.{" "}
                <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">
                  Cloudflare Privacy Policy
                </a>
              </li>
              <li>
                <strong>Supabase</strong> — Authentication and session
                management only. No financial data.{" "}
                <a href="https://supabase.com/privacy" target="_blank" rel="noopener noreferrer">
                  Supabase Privacy Policy
                </a>
              </li>
              <li>
                <strong>Plaid</strong> — Bank account connection and transaction data
                retrieval (client portal only).{" "}
                <a href="https://plaid.com/legal/#end-user-privacy-policy" target="_blank" rel="noopener noreferrer">
                  Plaid Privacy Policy
                </a>
              </li>
              <li>
                <strong>Stripe</strong> — Subscription billing for the Compound
                app and Compound for Coaches platform. Stripe receives your
                email, billing name, and payment details; it never receives
                your financial data from the portal.{" "}
                <a href="https://stripe.com/privacy" target="_blank" rel="noopener noreferrer">
                  Stripe Privacy Policy
                </a>
              </li>
              <li>
                <strong>Resend</strong> — Transactional email delivery (sign-in
                links, billing receipts, coach invitations, data export
                notifications). Resend receives your email address and the
                message contents.{" "}
                <a href="https://resend.com/legal/privacy-policy" target="_blank" rel="noopener noreferrer">
                  Resend Privacy Policy
                </a>
              </li>
              <li>
                <strong>Google Analytics</strong> — Site analytics and traffic
                measurement (marketing site only — never inside the portal).{" "}
                <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
                  Google Privacy Policy
                </a>
              </li>
              <li>
                <strong>ConvertKit (Kit)</strong> — Email marketing and list management.{" "}
                <a href="https://kit.com/privacy" target="_blank" rel="noopener noreferrer">
                  ConvertKit Privacy Policy
                </a>
              </li>
              <li>
                <strong>Calendly</strong> — Appointment booking for coaching calls.{" "}
                <a href="https://calendly.com/privacy" target="_blank" rel="noopener noreferrer">
                  Calendly Privacy Policy
                </a>
              </li>
              <li>
                <strong>Teachable</strong> — Online course hosting and delivery.{" "}
                <a href="https://teachable.com/privacy-policy" target="_blank" rel="noopener noreferrer">
                  Teachable Privacy Policy
                </a>
              </li>
              <li>
                <strong>Sanity</strong> — Content management for blog posts and
                marketing content. Sanity receives only published marketing
                content, never personal or financial data.{" "}
                <a href="https://www.sanity.io/legal/privacy" target="_blank" rel="noopener noreferrer">
                  Sanity Privacy Policy
                </a>
              </li>
            </ul>

            {/* 8. Data Retention */}
            <h2>8. Data Retention</h2>
            <p>
              We retain your personal information for as long as necessary to provide
              our services or as required by law.
            </p>
            <ul>
              <li>
                <strong>Active client portal data</strong> — Accounts,
                transactions, budgets, goals, and debts are retained for as
                long as your subscription is active. Transaction history older
                than 24 months is moved from our hot database to Cloudflare R2
                object storage and remains accessible to you via the export
                feature.
              </li>
              <li>
                <strong>Account deletion</strong> — When you initiate
                deletion from your settings, your account enters a 7-day
                grace period during which you can cancel and restore access.
                After the grace period, every owned record across our
                databases is permanently erased, all Plaid bank connections
                are revoked, and your authentication account is removed. No
                manual support request is required.
              </li>
              <li>
                <strong>Audit logs</strong> — Authentication events, coach
                accesses, and administrative actions are retained for 90
                days in our hot store and then archived to Cloudflare R2
                for compliance recordkeeping. Email-delivery events (bounces
                and complaints) are kept for one year as deliverability
                evidence; all other email events for 90 days.
              </li>
              <li>
                <strong>Email subscribers</strong> — We keep your email address and
                name until you unsubscribe or request deletion.
              </li>
              <li>
                <strong>Analytics data</strong> — Retained according to Google
                Analytics and Cloudflare&apos;s default retention settings (typically
                14 months for Google Analytics).
              </li>
              <li>
                <strong>Booking records</strong> — Calendly retains appointment data
                per their own retention policy.
              </li>
            </ul>

            {/* 9. Your Rights and Data Deletion */}
            <h2>9. Your Rights and Data Deletion</h2>
            <p>
              Depending on your location, you may have the right to:
            </p>
            <ul>
              <li>Access the personal information we hold about you</li>
              <li>Correct inaccurate or incomplete information</li>
              <li>Request deletion of your personal data</li>
              <li>Opt out of marketing communications at any time</li>
              <li>Lodge a complaint with a data protection authority</li>
            </ul>
            <p>
              <strong>To delete your account:</strong> Self-serve deletion is
              available from <em>Settings &rarr; Data &amp; privacy</em> inside
              the portal. Initiating deletion starts a 7-day grace period
              (you can cancel from a banner in the app), after which your
              account, financial data, Plaid connections, and authentication
              record are all permanently erased automatically. No support
              ticket required.
            </p>
            <p>
              <strong>To export your data first:</strong> The same settings
              page lets you request a JSON or CSV export of every record we
              hold for your account, delivered via a secure download link
              that expires in 7 days.
            </p>
            <p>
              To make any other privacy request, email us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. We will
              respond within a reasonable timeframe.
            </p>

            {/* 10. Children's Privacy */}
            <h2>10. Children&apos;s Privacy</h2>
            <p>
              Make It Compound is not directed at children under the age of 13. We do
              not knowingly collect personal information from children. If you believe
              a child under 13 has provided us with personal information, please
              contact us immediately and we will take steps to delete that information.
            </p>

            {/* 11. Changes */}
            {/* 11. Compound for Coaches — coach←→client data relationships */}
            <h2>11. Compound for Coaches (B2B platform)</h2>
            <p>
              Compound for Coaches lets subscribed financial coaches view their connected
              clients&apos; budget data so they can provide informed coaching support. This
              section covers exactly what coaches can see, what they cannot, and how
              clients stay in control.
            </p>

            <p><strong>The connection is opt-in.</strong> A coach can only see a client&apos;s
              data after the client has either (a) entered the coach&apos;s code in their
              own settings, or (b) accepted an invitation email from that coach by
              creating their own Compound account through the invitation link. We never
              connect a client to a coach without an explicit action by the client.
            </p>

            <p><strong>What a connected coach can see.</strong> Read-only access to the
              client&apos;s budget, transactions, accounts, goals, and debts. The same data
              the client sees in their own dashboard — no more, no less.
            </p>

            <p><strong>What a connected coach cannot do.</strong> Coaches cannot create,
              edit, or delete anything in a client&apos;s account. They cannot view another
              coach&apos;s clients. They cannot move money, change settings, or contact
              third parties on the client&apos;s behalf.
            </p>

            <p><strong>Session notes are coach-private.</strong> Coaches may keep private
              notes about each client (session date, topics discussed, follow-ups).
              These notes are encrypted at rest, are visible only to the coach who
              wrote them, and are never shown to the client. Clients cannot read,
              modify, or be informed of the contents of a coach&apos;s notes about them.
              We treat this as a strict privacy boundary in both code and policy.
            </p>

            <p><strong>Transparency log.</strong> Every time a coach views the client&apos;s
              data, the access is recorded in an append-only log that the client can
              review at any time from their settings. The log records the coach, the
              timestamp, and the type of access — no surprises.
            </p>

            <p><strong>Disconnection.</strong> A client can sever the connection at any
              time from their settings page. Disconnection is immediate and irreversible
              without a new invitation. The client&apos;s data stays with them; the coach
              loses all access on the next request.
            </p>

            <p><strong>Admin access.</strong> When the platform administrator (the single
              <code> ADMIN_EMAIL</code> account) views a client&apos;s data for support or
              compliance purposes, the access is logged with an <code>ADMIN_</code>
              prefix in the same transparency log so the client can tell admin access
              apart from coach access. Admin cannot read coach-private session notes,
              even with full database access — that boundary is enforced both in the
              code and as policy.
            </p>

            <p><strong>What we share with the coach&apos;s payment processor.</strong> If a
              coach holds a paid Compound for Coaches subscription, we share their
              name, email, and subscription metadata with Stripe (our payment
              processor) for billing. We do not share any client data with Stripe.
              Stripe&apos;s own privacy policy applies to their handling of that data.
            </p>

            <p><strong>If the coach&apos;s subscription lapses.</strong> The coach loses
              access to the coach dashboard, but the connection record is preserved
              and the client&apos;s data is untouched. The coach can resubscribe at any
              time and regain access without re-inviting the client.
            </p>

            <h2>12. Changes to This Policy</h2>
            <p>
              We may update this Privacy Policy from time to time to reflect changes
              in our practices or applicable law. When we do, we will revise the
              &ldquo;Last updated&rdquo; date at the top of this page. For material
              changes affecting client portal users, we will notify you by email.
              Continued use of the site or portal after any changes constitutes your
              acceptance of the updated policy.
            </p>

            {/* 12. Contact */}
            <h2>13. Contact Us</h2>
            <p>
              If you have questions, concerns, or requests related to this Privacy
              Policy or how we handle your data, please contact us:
            </p>
            <p>
              <strong>Make It Compound</strong>
              <br />
              Email:{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
              <br />
              Website:{" "}
              <a href="https://makeitcompound.com">makeitcompound.com</a>
            </p>

          </div>
        </div>

        {/* Bottom nav */}
        <div className="mt-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-slate-500">
          <Link href="/" className="hover:text-brand-green transition-colors">
            ← Back to Make It Compound
          </Link>
          <div className="flex gap-5">
            <Link href="/terms" className="hover:text-brand-green transition-colors">
              Terms
            </Link>
            <Link href="/contact" className="hover:text-brand-green transition-colors">
              Contact
            </Link>
            <Link href="/coaches/apply" className="hover:text-brand-green transition-colors">
              Sign Up as a Coach
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
