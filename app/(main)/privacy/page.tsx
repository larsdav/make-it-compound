import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/privacy" },
  title: "Privacy Policy",
  description:
    "How Make It Compound collects, uses, and protects your personal information — including financial data in the client portal.",
};

const LAST_UPDATED = "June 16, 2026";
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
          <p className="text-gray-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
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

            <h3>Information You Give Us — Public Site</h3>
            <p>
              We collect information you voluntarily provide when you:
            </p>
            <ul>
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

            <h3>Information You Give Us — Client Portal</h3>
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
                <strong>Budget method and financial planning data</strong> — In
                addition to bank transaction data, Compound stores financial
                planning data you create directly: which budgeting methodology
                you use, your stated monthly income, fixed bill schedules
                (merchant, amount, due day), sinking funds (savings goals with
                monthly contributions and annual targets), your budget
                categories or buckets and their spending targets, and the
                assignment of each transaction to a category or bucket
                (whether you assigned it manually, a rule assigned it, or our
                AI suggested it — we record which). If your coach uses a
                custom budgeting framework, your setup also includes a copy
                of your coach&apos;s category structure taken at setup time.
                This is data you (or your coach) created — it is not raw bank
                data, and it is stored in our systems like the rest of your
                portal data.
              </li>
              <li>
                <strong>Budget method change history</strong> — When you (or
                your coach) change which budgeting methodology you use, we
                record the change: the previous method, the new method, who
                made the change, and when. We keep this history for customer
                support (including restoring a previous setup if you change
                your mind) and for product analytics; see Section 8 for
                retention.
              </li>
              <li>
                <strong>Household data</strong> — If you invite a partner or
                family member to share your budget (up to six people per
                household), we store the email address you invite and record
                the household relationship for both the owner and each member.
                What household members can see is described in Section 4.
              </li>
              <li>
                <strong>Profile information</strong> — Your name, household size,
                and estimated monthly income that you provide during onboarding.
              </li>
            </ul>

            <h3>Information Collected Automatically</h3>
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
              This information appears in standard server request logs processed by{" "}
              <strong>Cloudflare</strong>, our hosting provider. We do not run
              third-party advertising or cross-site tracking scripts on the site.
            </p>
            <p>
              <strong>Product analytics inside the app.</strong> When you use the
              Compound app or coach platform, we record server-side usage events
              (for example: &ldquo;budget viewed,&rdquo; &ldquo;subscription
              started,&rdquo; &ldquo;bank connected&rdquo;) in Cloudflare&apos;s
              analytics platform, tagged with your account identifier and plan tier
              so we can understand feature usage and improve the product. These
              events describe <em>what feature was used</em> — they never include
              transaction amounts, merchant names, balances, or any other contents
              of your financial data.
            </p>

            <h3>Cookies</h3>
            <p>
              We use a small number of cookies to make the site work properly. The
              client portal uses cookies managed by Supabase solely for
              authentication and session management, plus our own cookies for
              session-timeout and security step-up checks — these are strictly
              necessary and contain no financial data. We do not currently set
              third-party analytics or advertising cookies. You can control cookies
              through your browser settings. For a full list, see our{" "}
              <Link href="/cookies">Cookie Policy</Link>.
            </p>

            {/* 3. How We Use Your Information */}
            <h2>3. How We Use Your Information</h2>
            <p>We use the information we collect to:</p>
            <ul>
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
              <li>
                <strong>Client portal only — budget method personalization:</strong>{" "}
                We use your selected budgeting methodology to determine how
                your transactions are categorized, how your dashboard is laid
                out, and how AI-generated summaries are worded. Your method
                selection is part of your portal data and is never shared with
                third parties or used for advertising.
              </li>
              <li>
                <strong>Client portal only — AI features:</strong> Process your
                transaction data (merchant name, amount, date, category) with
                artificial-intelligence models to power in-app features:
                automatic transaction categorization, assignment of
                transactions to your budget method&apos;s categories or
                buckets, spending observations and summaries, anomaly alerts,
                natural-language search over your transactions, and (for
                coaches) pre-session briefs. Your budget setup data — your
                method, categories or buckets, targets, and recent spending
                against them — is also included when generating method-aware
                summaries and your coach&apos;s session-prep brief. If your
                coach uses a custom budgeting framework, the AI prompt
                includes your coach&apos;s bucket names, descriptions, and
                example transactions, because those define your categories.
                These models run on <strong>Cloudflare Workers AI</strong>{" "}
                — Cloudflare&apos;s AI infrastructure — which means the model
                processing your transaction descriptions, amounts, and merchant
                names runs inside the same Cloudflare environment that already
                hosts your data. Workers AI does not retain your data between
                calls, we do not use your data to train AI models, and we do
                not send your financial data to any AI provider outside
                Cloudflare. To reduce processing costs, AI responses are
                cached for a short period: categorization and bucket-mapping
                responses for up to 7 days via Cloudflare AI Gateway, and
                generated summaries between 1 hour and 7 days depending on
                the feature (coach session-prep briefs for 4 hours). AI
                category assignments are suggestions: assignments below our
                confidence threshold are left for your manual review,
                AI-assigned rows are flagged so you and your coach can tell
                them apart from your own, and a manual assignment always
                overrides the AI. In-app content generated by AI is labeled
                as such where displayed. See Section 9 for how to opt out of
                AI processing.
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
                Every database query is scoped server-side to the authenticated
                user&apos;s <strong>household</strong>. If you are part of a
                shared household, your household members can see the same
                shared budget, transaction, and net worth data as you — this is
                intentional and is what makes household budgeting work. Users
                who have not joined a household are isolated to their own data
                only. A tampered request cannot cross household boundaries.
              </li>
              <li>
                Sensitive values are encrypted at the application layer with
                AES-256-GCM before storage — including Plaid access tokens,
                coach-private session notes, and the last-four account
                masking digits.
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
            <p>
              <strong>Your household partner.</strong> If you invite a partner
              to share your budget, household members see the combined
              household view: the shared budget dashboard and setup, the
              household transaction feed and category assignments, sinking
              fund and goal progress, and net worth data. Each member keeps
              their own login and their own account. A household member{" "}
              <strong>cannot</strong>: change your budgeting methodology
              (budget setup is per-person), disconnect your bank accounts
              (bank connections belong to the person who linked them), change
              your subscription, see your Plaid credentials, or read your
              coach&apos;s private session notes (those are visible to no one
              but the coach — see Section 11). The household owner can remove
              any member at any time from settings; a member who wants to
              leave can ask the owner to remove them or contact us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
              Removal ends the shared view immediately and each person keeps
              their own data; the household membership link itself is removed
              (we do not retain a separate record of dissolved households
              beyond our standard audit logs).
            </p>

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
            <p>
              <strong>Your rights as an authorized third party under CFPB §1033 (Personal
              Financial Data Rights):</strong> When you connect a bank account via Plaid,
              you are authorizing Make It Compound as a third party to receive a
              limited set of your financial data from your bank. You may revoke that
              authorization at any time from the Accounts page in your portal or
              directly at <a href="https://my.plaid.com" target="_blank" rel="noopener noreferrer">my.plaid.com</a>;
              revocation stops further data retrieval immediately and revokes the
              Plaid access token on our side. We collect only the data described
              above, use it only for the dashboard and coaching purposes described
              in Section 3, do not retain it longer than necessary, and do not
              re-sell or otherwise monetize it. To request deletion of bank-derived
              data we hold about you, use the self-serve account deletion in
              <em> Settings &rarr; Data &amp; privacy</em> or email{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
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
                <strong>Paddle</strong> — Merchant of Record and subscription
                billing for the Compound app and Compound for Coaches platform.
                Paddle receives your email, billing name, and payment details;
                it never receives your financial data from the portal.{" "}
                <a href="https://www.paddle.com/legal/privacy" target="_blank" rel="noopener noreferrer">
                  Paddle Privacy Policy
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
                <strong>Client portal data</strong> — Accounts, transactions,
                budgets, goals, and debts are retained for as long as your
                account exists. <strong>Cancelling your subscription does not
                delete your data</strong> — your bank connections are
                disconnected at the end of the paid period, but your budget and
                history are kept so you can resubscribe and pick up where you
                left off. Data is permanently erased only when you delete your
                account. Transaction history older than 24 months is moved from
                our hot database to Cloudflare R2 object storage and remains
                accessible to you via the export feature.
              </li>
              <li>
                <strong>Budget setup data</strong> — Your budget method setup
                (method, income, fixed bills, sinking funds, categories or
                buckets, targets, and transaction assignments) is retained for
                as long as your account exists, like the rest of your portal
                data. When you change budgeting methods, your previous setup
                is <strong>archived, not deleted</strong> — that is what lets
                you restore it if you change your mind — and archived setups
                are erased together with everything else when you delete your
                account. Cancelling your subscription does not delete your
                budget setup.
              </li>
              <li>
                <strong>Budget method change history</strong> — The record of
                when you changed budgeting methods is retained for the life of
                your account, for customer support and product improvement,
                and is erased when you delete your account.
              </li>
              <li>
                <strong>AI-generated summaries</strong> — Cached AI outputs
                (categorization responses, spending summaries, session-prep
                briefs) expire from our caches within hours to days (at most
                7 days; coach session-prep briefs within 4 hours) and are
                regenerated on demand. They are not stored long-term, with
                two exceptions that live alongside your account data: the
                weekly budget-health narrative and the narrative text inside
                your monthly reports.
              </li>
              <li>
                <strong>After you cancel</strong> — If you cancel a paid
                subscription, we may send you up to two &ldquo;come
                back&rdquo; emails (about 7 and 30 days after cancellation).
                These follow the marketing-email rules in Section 6: each one
                contains an unsubscribe link, and we stop if you resubscribe,
                unsubscribe, or delete your account.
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
              Regardless of where you live, you can exercise the following
              rights with respect to the information we hold about you:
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
              hold for your account — including your budget method setup,
              categories and buckets, targets, transaction assignments, and
              method change history — delivered via a secure download link
              that expires in 7 days.
            </p>
            <p>
              <strong>To opt out of AI processing:</strong> You can request
              that your transaction and budget data not be processed by the
              AI features described in Section 3 by emailing{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with the
              subject line &ldquo;AI Opt-Out.&rdquo; Because these features
              are built on AI processing, opting out disables automatic
              transaction categorization and bucket mapping, spending
              summaries and observations, anomaly narration,
              natural-language transaction search, and (if you work with a
              coach) your coach&apos;s AI session-prep brief for your
              account — you can keep using the portal with manual
              categorization. We will confirm by email when the opt-out is
              in effect.
            </p>
            <p>
              To make any other privacy request, email us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. We will
              verify the request by matching the email address against the
              authenticated account on file and respond within 45 days (we may
              extend once by an additional 45 days where reasonably necessary,
              with notice). You may authorize an agent to act on your behalf;
              we will require the agent to provide signed written permission
              from you and may ask you to verify your identity directly.

            </p>

            <h3>9.1 California residents (CCPA / CPRA)</h3>
            <p>
              California residents have the following rights under the
              California Consumer Privacy Act, as amended by the California
              Privacy Rights Act:
            </p>
            <ul>
              <li>
                <strong>Right to know.</strong> The categories and specific
                pieces of personal information we have collected, the
                categories of sources, the business or commercial purpose for
                collecting it, and the categories of third parties with whom
                we share it. These are disclosed in Sections 2, 3, 5, 7, and
                8 above.
              </li>
              <li>
                <strong>Right to delete</strong> personal information we have
                collected from you, subject to legal-retention exceptions.
              </li>
              <li>
                <strong>Right to correct</strong> inaccurate personal
                information we maintain about you.
              </li>
              <li>
                <strong>Right to opt out of sale or sharing.</strong> We do
                not sell personal information and do not share it for
                cross-context behavioral advertising as those terms are
                defined under California law. This right has no operative
                effect for us, but we honor it by policy. Our footer link
                titled &ldquo;Do Not Sell or Share My Personal Information&rdquo; reflects
                this commitment.
              </li>
              <li>
                <strong>Right to limit use of sensitive personal information.</strong>{" "}
                We use sensitive personal information (including financial
                account information) only for the purposes described in
                Section 3 and as permitted by CPRA &sect;7027(m). We do not
                use it to infer characteristics about you.
              </li>
              <li>
                <strong>Right to non-discrimination.</strong> We will not
                deny services, charge different prices, or provide a
                different level of quality because you exercise a CCPA
                right.
              </li>
            </ul>
            <p>
              <strong>Categories collected in the prior 12 months</strong>{" "}
              (as defined by Cal. Civ. Code &sect;1798.140): identifiers
              (name, email, IP); commercial information (subscription
              transactions); internet/network activity; geolocation
              (approximate, from IP); financial information (bank-account
              metadata and transactions, via Plaid); inferences (budget
              categories derived from transactions). We have not sold or
              shared (as those terms are defined) any of these categories in
              the last 12 months and do not knowingly collect personal
              information from anyone under 16 for sale or share.
            </p>

            <h3>9.2 Other U.S. state privacy rights</h3>
            <p>
              Residents of states with comprehensive privacy laws &mdash;
              including <strong>Virginia, Colorado, Connecticut, Utah,
              Texas, Oregon, Montana, Delaware, Iowa, New Hampshire, New
              Jersey, Tennessee, Minnesota</strong>, and others &mdash; have
              substantially similar rights to those described above:
              access, deletion, correction, portability, opt-out of targeted
              advertising and sale (n/a for us, as noted), and the right to
              appeal a denied request. To exercise any state privacy right,
              email{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with
              the subject line &ldquo;Privacy Request &mdash; [state].&rdquo;
              If we deny your request, you may appeal by replying within 60
              days; we will respond to the appeal within 45 days and, if we
              deny it, will provide contact information for your state
              attorney general.
            </p>

            <h3>9.3 EU, UK, and Swiss residents (GDPR / UK GDPR)</h3>
            <p>
              If you are in the EU, UK, or Switzerland and we process your
              personal data, we do so on the following lawful bases (Art. 6
              GDPR):
            </p>
            <ul>
              <li>
                <strong>Contract (Art. 6(1)(b)).</strong> Processing
                necessary to deliver Compound or Compound for Coaches once
                you sign up — including authentication, syncing the
                financial data you connect, and providing coach-visibility
                where applicable.
              </li>
              <li>
                <strong>Consent (Art. 6(1)(a)).</strong> Marketing emails,
                lead-magnet sign-ups, and the use of non-essential cookies.
                You can withdraw consent at any time without affecting the
                lawfulness of processing before withdrawal.
              </li>
              <li>
                <strong>Legitimate interests (Art. 6(1)(f)).</strong>{" "}
                Operating, securing, and improving the service; detecting
                fraud and abuse; managing customer support. We balance
                these interests against your rights and freedoms and you
                may object via{" "}
                <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
              </li>
              <li>
                <strong>Legal obligation (Art. 6(1)(c)).</strong>{" "}
                Tax/accounting recordkeeping, responding to lawful requests
                from authorities, and retaining bounce/complaint records
                for sender-reputation purposes.
              </li>
            </ul>
            <p>
              You also have the rights of <strong>access, rectification,
              erasure, restriction, portability, and objection</strong>{" "}
              under Articles 15&ndash;22, plus the right to lodge a complaint
              with a supervisory authority (in the UK, the Information
              Commissioner&apos;s Office). Cross-border transfers of personal
              data from the EU/UK to the United States rely on the EU&ndash;US
              Data Privacy Framework where applicable and on Standard
              Contractual Clauses with our sub-processors otherwise. We have
              not appointed an EU/UK representative under Art. 27 because
              our offering is not directed at EU/UK residents; if you
              believe an Art. 27 representative is required for our
              processing of your data, please contact us and we will assess
              and respond.
            </p>

            <h3>9.4 Financial data &mdash; GLBA &amp; state financial-privacy laws</h3>
            <p>
              Some of the information we collect through the client portal
              is &ldquo;nonpublic personal information&rdquo; as that term is
              defined in the Gramm-Leach-Bliley Act (GLBA). Make It Compound
              is not itself a &ldquo;financial institution&rdquo; under GLBA;
              we are a coaching and software provider that receives this
              information at your direction via Plaid (Section 5). We do
              not <strong>disclose</strong> nonpublic personal information
              to any non-affiliated third party except (a) to service
              providers that process the data on our behalf under
              confidentiality obligations (listed in Section 7), (b) as
              necessary to provide a product or service you requested, (c)
              with your consent, or (d) as required by law. State financial
              privacy laws (including California Financial Information
              Privacy Act and, where applicable, New York DFS Cybersecurity
              Regulation 23 NYCRR Part 500 and Vermont&apos;s GLBA
              implementation) inform our practices for residents of those
              states.
            </p>

            {/* 10. Minors' Privacy */}
            <h2>10. Minors&apos; Privacy</h2>
            <p>
              Make It Compound and the Compound app are intended for adults
              age 18 and over. We do not knowingly collect personal
              information from anyone under 13 (per the Children&apos;s
              Online Privacy Protection Act &mdash; &ldquo;COPPA&rdquo;) and
              do not knowingly create accounts for anyone under 18. If a
              parent or guardian believes a child has provided us with
              personal information, please contact{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we
              will delete the information promptly.
            </p>
            <p>
              <strong>Family-share and teen-summary features.</strong> Some
              optional features (for example, a teen budget summary shared
              from a parent&apos;s account) may surface limited information
              about a minor in a child&apos;s household. These features are
              opt-in by the account holder, do not create an independent
              account for the minor, do not target advertising to the
              minor, and do not enable the minor to log in. To the extent
              California&apos;s Age-Appropriate Design Code Act (AADC) or
              similar state laws apply to data we receive about minors
              between 13 and 17, we apply heightened privacy defaults
              consistent with those laws and do not profile minors except
              as necessary to provide the requested feature.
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
              client&apos;s budget, transactions, accounts, goals, and debts — the same data
              the client sees in their own dashboard. This includes the client&apos;s{" "}
              <strong>budget method and full budget setup</strong>: which budgeting
              methodology the client uses, stated monthly income, fixed bills, sinking
              funds, budget categories or buckets and their targets, spending against
              them, and which transaction assignments were made manually versus by AI.
              When a client changes budgeting methods, the coach is notified (by email
              and a dashboard flag showing the date of the change) so they can review
              the new setup. The coach also sees <strong>AI-generated session-prep
              summaries</strong> of the client&apos;s recent spending, which incorporate
              the client&apos;s budget setup data and are labeled with the budgeting
              method they describe. <strong>If the client is a member
              of a shared household, the coach sees the household&apos;s combined data</strong>{" "}
              (all household members&apos; transactions and accounts), exactly as the client
              does. Other household members are not separately notified that their data
              is visible to the client&apos;s coach; if household members share financial
              data, they share coach-visibility of that data too. Each household member
              can independently disconnect from a coach by contacting us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            <p><strong>Coaches who use a custom budgeting framework.</strong> Some
              coaches define their own budgeting framework (their own named buckets,
              descriptions, and example transactions). If your coach assigns you to
              their custom framework, a copy of that structure is stored with your
              setup, your transactions are categorized into the coach&apos;s buckets
              (including by AI, using the coach&apos;s bucket names and descriptions),
              and your coach sees your spending organized by their framework. Edits the
              coach later makes to their framework do not change your setup unless the
              coach explicitly updates yours.
            </p>

            <p><strong>What a connected coach cannot do.</strong> Coaches cannot create,
              edit, or delete the client&apos;s financial records — with one narrow
              exception: a coach can <strong>assign or reset the client&apos;s budgeting
              methodology</strong> (which budgeting framework the client&apos;s setup
              uses). A method reset archives the client&apos;s previous setup — it never
              deletes the client&apos;s data — and starts a fresh setup on the new
              method. Beyond that, coaches cannot view another
              coach&apos;s clients, move money, change settings, or contact
              third parties on the client&apos;s behalf.
            </p>

            <p><strong>Session notes are coach-private.</strong> Coaches may keep private
              notes about each client (session date, topics discussed, follow-ups).
              These notes are encrypted at rest, are visible only to the coach who
              wrote them, and are never shown to the client. Clients cannot read,
              modify, or be informed of the contents of a coach&apos;s notes about them.
              We treat this as a strict privacy boundary in both code and policy.{" "}
              <strong>When a client disconnects from a coach, those session notes are
              not deleted</strong> — they are the coach&apos;s own professional records,
              retained subject to the confidentiality obligations in the Coach Agreement.
            </p>

            <p><strong>Transparency log.</strong> Every time a coach views the client&apos;s
              data, the access is recorded in an append-only log that the client can
              review at any time from their settings. The log records the coach, the
              timestamp, and the type of access — no surprises.
            </p>

            <p><strong>Disconnection.</strong> A client can sever the connection at any
              time from their settings page. Disconnection is immediate and irreversible
              without a new invitation. The client&apos;s data stays with them; the coach
              loses all access on the next request. The coach&apos;s private session
              notes about the client are not deleted on disconnection — see
              &ldquo;Session notes are coach-private&rdquo; above.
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
              name, email, and subscription metadata with Paddle (our Merchant
              of Record) for billing. We do not share any client data with Paddle.
              Paddle&apos;s own privacy policy applies to their handling of that data.
            </p>

            <p><strong>If the coach&apos;s subscription ends.</strong> When a coach&apos;s
              subscription ends (cancellation or non-payment), the coaching connection
              is closed: the coach immediately loses access to the client&apos;s data,
              and each affected client is notified by email that the relationship has
              ended. The client&apos;s own data is untouched. A coach who resubscribes
              can re-invite previous clients, and each client chooses whether to
              reconnect. The coach&apos;s private session notes are retained for 90
              days after cancellation and then moved off the platform into encrypted
              cold storage.
            </p>

            <h2>12. Security Incidents and Breach Notification</h2>
            <p>
              We maintain technical and organizational security measures designed to
              protect your personal and financial data. In the event of a security
              incident that we determine has resulted in, or is likely to result in,
              unauthorized access to your personal or financial data, we will:
            </p>
            <ul>
              <li>
                <strong>Investigate promptly.</strong> Upon detecting or being
                notified of a potential incident, we will investigate to assess
                the nature, scope, and likely impact.
              </li>
              <li>
                <strong>Notify affected users.</strong> If we confirm a breach
                that is reasonably likely to result in harm to you, we will
                notify you by email to the address on your account{" "}
                <strong>within 72 hours</strong> of confirming the breach (or
                as soon as feasible, if the scope of affected accounts takes
                longer to determine). The notice will describe: what happened,
                the types of information involved, steps we have taken or are
                taking, and what you can do to protect yourself.
              </li>
              <li>
                <strong>Notify authorities where required.</strong> We will
                report confirmed breaches to applicable data protection
                authorities (including state attorneys general under U.S.
                state breach notification laws, and supervisory authorities
                under GDPR Art. 33 within 72 hours where applicable) as required
                by law.
              </li>
              <li>
                <strong>Remediate.</strong> We will take reasonable steps to
                contain the incident, remediate vulnerabilities exploited, and
                prevent recurrence.
              </li>
            </ul>
            <p>
              If you believe your account has been compromised, please notify us
              immediately at{" "}
              <a href="mailto:security@makeitcompound.com">security@makeitcompound.com</a>{" "}
              or{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. We will
              investigate and respond promptly.
            </p>

            <h2>13. Changes to This Policy</h2>
            <p>
              We may update this Privacy Policy from time to time to reflect
              changes in our practices or applicable law. When we do, we
              will revise the &ldquo;Last updated&rdquo; date at the top of
              this page. For <strong>material</strong> changes affecting how
              we collect, use, or share your financial data, we will notify
              affected portal users by email <strong>at least 30 days
              before</strong> the change takes effect and, where required
              by applicable law, will obtain your affirmative consent before
              the new processing begins. Continued use after a non-material
              update constitutes acceptance; for material changes, your
              continued use after the notice period constitutes acceptance.
            </p>

            {/* 14. Contact */}
            <h2>14. Contact Us</h2>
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
              Security disclosures:{" "}
              <a href="mailto:security@makeitcompound.com">security@makeitcompound.com</a>
              <br />
              Mailing address: 12527 Central Ave NE #256, Blaine, MN 55434
              <br />
              Website:{" "}
              <a href="https://makeitcompound.com">makeitcompound.com</a>
            </p>

          </div>
        </div>

        {/* Bottom nav */}
        <div className="mt-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-gray-500">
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
              Apply as a Coach
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
