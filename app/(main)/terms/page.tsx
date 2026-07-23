import type { Metadata } from "next";
import Link from "next/link";
import Heading from "@/components/ui/Heading";
import TextLink from "@/components/ui/TextLink";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  alternates: { canonical: "/terms" },
  title: "Terms & Conditions",
  description:
    "Terms and conditions governing your use of Make It Compound — including the budgeting app, the coach platform, and bank connection features.",
  openGraph: { url: `${SITE_URL}/terms` },
};

import { TERMS_VERSION, COACH_AGREEMENT_VERSION } from "@/lib/legal/versions";

const LAST_UPDATED = "July 9, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";

export default function Terms() {
  return (
    <div className="bg-brand-cream min-h-screen">

      {/* ── Slim header ── */}
      <div className="bg-white border-b border-stone-200">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <TextLink href="/" className="text-sm mb-4 inline-block">
            ← Make It Compound
          </TextLink>
          <Heading level={1}>Terms &amp; Conditions</Heading>
          <p className="text-gray-500 text-sm mt-2">
            Last updated: {LAST_UPDATED}{" "}
            <span className="text-gray-400">· Terms version {TERMS_VERSION} · Coach Agreement version {COACH_AGREEMENT_VERSION}</span>
          </p>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">

            {/* 1. Acceptance of Terms */}
            <h2>1. Acceptance of Terms</h2>
            <p>
              These Terms &amp; Conditions (&ldquo;Terms&rdquo;) are a binding
              agreement between you and <strong>Make It Compound LLC</strong>{" "}
              (&ldquo;Make It Compound,&rdquo; &ldquo;we,&rdquo; &ldquo;us,&rdquo;
              or &ldquo;our&rdquo;). By accessing or using{" "}
              <a href="https://makeitcompound.com">makeitcompound.com</a>{" "}
              (the &ldquo;Site&rdquo;), logging into the client portal,
              or subscribing to our software, you agree to be bound by these Terms.
              If you do not agree to these Terms, please do
              not use the Site, the portal, or our services.
            </p>
            <p>
              These Terms apply to all visitors, newsletter subscribers,
              app subscribers, coaches, and client portal users. We reserve the right to update these
              Terms at any time — see Section 15 for details.
            </p>
            <p>
              <strong>Age requirement.</strong> You must be at least{" "}
              <strong>18 years old</strong> to create an account or purchase any
              service from Make It Compound. By accepting these Terms, you represent
              that you are 18 or older. If you are under 18, do not create an account
              or submit any information to us.
            </p>

            {/* 2. About Our Services */}
            <h2>2. About Our Services</h2>
            <p>
              Make It Compound provides
              a financial-software platform — including a self-serve budgeting
              and personal-finance app with personal financial dashboards,
              budgeting tools, goal tracking, and bank account connectivity —
              along with educational content and free
              resources. Any personalized financial coaching is delivered by
              independent coaches who use the platform; Make It Compound provides
              the software, not the coaching itself (see Sections 6 and 13.6).
            </p>
            <p>
              <strong>
                We are a financial-software and educational service, not a
                licensed financial advisor, registered investment advisor, CPA,
                or attorney.
              </strong>{" "}
              Nothing on this Site or displayed in the client
              portal constitutes legal, tax, accounting, or
              investment advice. All content is educational and informational in nature.
            </p>
            <p>
              You are solely responsible for any financial decisions you make. We encourage
              you to consult with a licensed professional before making significant financial
              decisions.
            </p>

            {/* 3. Client Portal — Access and Acceptable Use */}
            <h2>3. Client Portal — Access and Acceptable Use</h2>

            <h3>Access</h3>
            <p>
              The Compound app at <code>/app</code> is available to anyone who
              creates a Compound account and maintains an active subscription —
              either a consumer subscription (Compound, $9.99/month or $99/year) or
              an active Compound for Coaches subscription (which includes the
              consumer app). You can sign up at{" "}
              <Link href="/signup">makeitcompound.com/signup</Link>. No invitation
              is required.
            </p>
            <p>
              The Compound for Coaches platform at <code>/coach</code> is available
              to approved coaches with an active coach subscription. Coaches apply
              at{" "}
              <Link href="/coaches/apply">makeitcompound.com/coaches/apply</Link>.
            </p>
            <p>
              Portal access may be suspended or terminated at our discretion for
              the reasons described in Section 10 — Termination.
            </p>

            <h3>Account Security</h3>
            <p>
              You are responsible for maintaining the confidentiality of your account.
              The portal uses magic-link email authentication — never share a sign-in link
              with anyone. Notify us immediately at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> if you suspect
              unauthorized access to your account.
            </p>

            <h3>Acceptable Use</h3>
            <p>
              You may use the client portal only for your own personal financial
              management. You agree <strong>not</strong> to:
            </p>
            <ul>
              <li>Share your portal access with any other person (household members have their own accounts)</li>
              <li>Use the portal for any commercial, business, or third-party purpose</li>
              <li>Attempt to access any other user&apos;s data</li>
              <li>Probe, scan, or test the security of the portal without our prior written authorization</li>
              <li>Introduce malicious code, scripts, or automated bots</li>
              <li>Reverse-engineer, copy, or redistribute any part of the portal software</li>
              <li>Use the portal in any way that violates applicable law</li>
            </ul>

            <h3>Household access</h3>
            <p>
              The portal lets you invite a partner or family member to share
              your budget as a household (currently one additional member). By
              inviting someone to your household, you authorize them to view the combined household
              financial data described in Section 4 of the{" "}
              <Link href="/privacy">Privacy Policy</Link> — including your
              budget setup, transaction feed, and goal progress — and you are
              responsible for ensuring the people you invite understand what
              they will be able to see. Each household member has their own
              account and login; sharing a single login remains prohibited.
              The household owner may remove any member at any time from
              settings, which ends the shared view immediately.
            </p>

            <h3>Security research and vulnerability disclosure</h3>
            <p>
              We welcome good-faith security research. If you discover a
              vulnerability in our systems, please report it to{" "}
              <a href="mailto:security@makeitcompound.com">security@makeitcompound.com</a>{" "}
              before disclosing it publicly. We ask that you: (a) give us reasonable
              time to investigate and fix the issue before public disclosure; (b) avoid
              accessing, modifying, or exfiltrating data beyond what is necessary to
              demonstrate the vulnerability; and (c) not perform denial-of-service
              testing or social engineering. We will not take legal action against
              researchers who follow these guidelines in good faith.
            </p>

            {/* 4. Bank Connections and Plaid */}
            <h2>4. Bank Connections and Plaid</h2>
            <p>
              The client portal offers optional bank account connectivity powered by{" "}
              <strong>Plaid Technologies, Inc.</strong> By choosing to connect a bank
              account, you agree to the{" "}
              <a
                href="https://plaid.com/legal/#end-user-privacy-policy"
                target="_blank"
                rel="noopener noreferrer"
              >
                Plaid End User Privacy Policy
              </a>{" "}
              in addition to these Terms.
            </p>

            <h3>How It Works</h3>
            <p>
              When you connect a bank account, you are redirected to a secure Plaid-hosted
              interface where you authenticate directly with your bank. Make It Compound
              does not receive or store your bank username, password, or full account
              numbers at any time. Plaid provides us with a limited-access token that
              allows retrieval of account balances and transaction history for display in
              your portal.
            </p>

            <h3>Data Usage Limitations</h3>
            <p>
              Data obtained through Plaid is used <strong>solely</strong> to power your
              personal financial dashboard. We do not:
            </p>
            <ul>
              <li>Use your bank data for credit decisions or credit scoring</li>
              <li>Sell your bank data to any third party</li>
              <li>Use your bank data for advertising targeting or profiling</li>
              <li>Share your bank data with your coach beyond what is displayed in the portal</li>
              <li>Retrieve any new bank data after you disconnect your accounts — disconnection
                  revokes the access token immediately. Transactions already synced into your
                  portal remain part of your account history until you delete them or delete
                  your account (see the Privacy Policy, Section 8)</li>
            </ul>

            <h3>Disconnecting</h3>
            <p>
              You may disconnect any bank connection at any time from the Accounts page
              in your portal. Disconnection revokes our Plaid access token and stops
              further data retrieval. You can also manage connections at{" "}
              <a href="https://my.plaid.com" target="_blank" rel="noopener noreferrer">
                my.plaid.com
              </a>
              .
            </p>

            {/* 5. Financial Data */}
            <h2>5. Financial Data and Portal Content</h2>
            <p>
              The financial data displayed in your portal — including balances, transactions,
              budgets, and net worth — is presented for your personal informational and
              coaching purposes only. We make no representation that the data is complete,
              accurate, or current at any given moment. Bank sync delays and data format
              differences may cause discrepancies between portal figures and your actual
              account statements. Always verify important figures directly with your
              financial institution.
            </p>
            <p>
              You are responsible for the accuracy of any data you manually enter into the
              portal, including manual account balances, transaction imports, and budget
              figures.
            </p>
            <p>
              <strong>Budget method data.</strong> Your budget setup — the
              budgeting methodology you use, your income, bills, sinking
              funds, categories or buckets, targets, and transaction
              assignments — is your personal financial planning data. We do
              not use it for advertising or sell or share it with third
              parties; it is retained and deletable per Section 8 of the{" "}
              <Link href="/privacy">Privacy Policy</Link>. Changing budgeting
              methods archives your previous setup rather than deleting it,
              so a completed previous setup can be restored from your
              settings if you change your mind.
            </p>

            <h3>5.1 Artificial intelligence features</h3>
            <p>
              Certain features of the Compound app use artificial intelligence models
              (collectively, <strong>&ldquo;AI Features&rdquo;</strong>) to generate
              content based on your financial data. AI Features currently include, but
              are not limited to: personalized spending observations displayed on the
              dashboard, cash-flow forecast observations, transaction auto-categorization
              suggestions, assignment of transactions to your budget method&apos;s
              categories or buckets, spending change summaries, natural-language answers
              to questions about your transaction history, spending anomaly alerts, and —
              for coaches — pre-session brief summaries and personalized client outreach
              email copy. AI Features process your transaction data and your budget setup
              data as described in Section 3 of the{" "}
              <Link href="/privacy">Privacy Policy</Link>, which also describes
              result caching and how to opt out of AI processing. AI category
              and bucket assignments are suggestions — low-confidence
              assignments are left for your review, and your manual assignment
              always overrides the AI&apos;s.
            </p>
            <p>
              <strong>
                AI-generated content is informational only. It does not constitute
                financial, tax, investment, accounting, or legal advice of any kind.
              </strong>{" "}
              AI outputs may be inaccurate, incomplete, out of date, or unsuitable for
              your circumstances. AI models can make mistakes, and no AI-generated
              content has been reviewed by a licensed financial professional.
            </p>
            <p>
              You are solely responsible for any financial decision you make, regardless
              of whether AI-generated content influenced that decision. We strongly
              encourage you to verify any financially significant figures or suggestions
              directly with a qualified professional before acting on them.
            </p>
            <p>
              We reserve the right to add, modify, or remove AI Features at any time.
              Where we label content as AI-generated within the app, that label is
              provided for transparency and does not imply any additional warranty about
              the accuracy of that content.
            </p>

            {/* 6. Connecting With a Coach */}
            <h2>6. Connecting With a Coach</h2>

            <p>
              <strong>Make It Compound is software, not a coaching service.</strong>{" "}
              We provide a self-serve budgeting app and the Compound for Coaches
              SaaS platform, and these software subscriptions are the only
              products sold and billed through Paddle (see Section 10b). We do
              not provide financial coaching ourselves. Any coaching is provided
              by <strong>independent third-party coaches</strong> to their own
              clients using the platform; Make It Compound supplies only the
              software and is not a party to, and does not deliver, that coaching.
            </p>

            <h3>Platform subscriptions</h3>
            <p>
              Access to Compound and Compound for Coaches is sold and billed
              through <strong>Paddle.com Market Limited (&ldquo;Paddle&rdquo;)</strong>,
              our Merchant of Record, on an automatically renewing subscription
              basis, as described in detail in Section 10b. Paddle is the
              authorized reseller and seller of record for these subscriptions;
              it processes your payment, appears on your card or bank statement,
              and is responsible for charging and remitting any applicable sales
              tax or VAT. Platform subscriptions are governed by Section 10b and
              Paddle&apos;s buyer terms.
            </p>

            <h3>Connecting with a coach</h3>
            <p>
              When you connect your Compound account to a coach, you
              authorize that coach to view your budget setup and budgeting
              methodology, your transaction and account data, and
              AI-generated summaries of your spending, and to assign or reset
              your budgeting methodology, all as described in Section 11 of
              the <Link href="/privacy">Privacy Policy</Link>. You can
              disconnect from a coach at any time from your settings.
              Coaches on Compound for Coaches are independent providers — not
              employees or agents of Make It Compound — and Make It Compound
              is not a party to, and does not guarantee the quality or
              outcome of, any coaching relationship (see Sections 13.2 and
              13.6).
            </p>

            <h3>Results disclaimer</h3>
            <p>
              Financial results are not guaranteed. Any coaching you obtain from
              an independent coach through the platform is that coach&apos;s own
              service, and its outcomes depend on each client&apos;s effort,
              circumstances, starting financial position, and consistency of
              implementation &mdash; Make It Compound does not guarantee them.
              Testimonials shared on this Site represent individual experiences
              and are not a guarantee of similar results for any other person.
            </p>

            {/* 8. Free Resources */}
            <h2>7. Free Resources</h2>
            <p>
              Free downloads, including any templates, guides, or checklists offered on
              this Site, are provided for your personal, non-commercial use only. You may
              not resell, redistribute, or publish these materials as your own without our
              written permission.
            </p>
            <p>
              Free resources are provided &ldquo;as is.&rdquo; While we strive for
              accuracy, we make no warranties about the completeness or fitness of the
              materials for any particular purpose.
            </p>

            {/* 9. Intellectual Property */}
            <h2>8. Intellectual Property</h2>
            <p>
              All content on this Site and in the client portal — including text,
              graphics, logos, videos, blog posts, free downloads,
              portal software and design, and the Make It Compound brand — is owned by
              Make It Compound and protected by applicable copyright and intellectual
              property law.
            </p>
            <p>
              You may not reproduce, distribute, modify, publicly display, or create
              derivative works from any of our content without prior written permission.
              Requests can be sent to{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            <h3>8.1 Your content &mdash; ownership and license to us</h3>
            <p>
              You retain all ownership rights in the content you submit to
              or generate through the Site or portal, including manually-
              entered transactions, budgets, goals, profile fields,
              messages, session-note content authored by you, and any
              content you upload or import (collectively, <strong>&ldquo;Your
              Content&rdquo;</strong>). You grant Make It Compound a
              worldwide, non-exclusive, royalty-free, fully paid-up
              license to <strong>host, store, reproduce, display,
              transmit, and create derivative works of</strong> Your
              Content solely as necessary to (a) operate, secure, and
              improve the Site, portal, and our services for you and any
              users you have authorized (for example, a connected coach or
              household member), (b) generate aggregated or de-identified
              data that does not identify you, and (c) comply with law.
              This license terminates when Your Content is deleted from
              our systems, except for: (i) backup copies retained for a
              reasonable period for disaster-recovery purposes; (ii)
              aggregated or de-identified data; and (iii) records we are
              required to retain by law.
            </p>
            <p>
              You represent and warrant that Your Content does not
              infringe any third party&apos;s rights and that you have
              all rights necessary to grant the license above.
            </p>
            <p>
              <strong>DMCA / copyright complaints.</strong> If you believe
              content on the Site infringes a copyright you own or
              control, send a notice that complies with 17 U.S.C.
              &sect;512(c) to{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with
              the subject line &ldquo;DMCA Notice.&rdquo; The notice must
              identify the copyrighted work, the allegedly infringing
              material (with a URL or sufficient detail to locate it),
              your contact information, a good-faith statement that the
              use is not authorized, a statement under penalty of perjury
              that the information is accurate and you are authorized to
              act, and your physical or electronic signature.
            </p>

            {/* 10. Email List */}
            <h2>9. Email List</h2>
            <p>
              By submitting your email address on this Site, you agree to receive emails
              from Make It Compound related to the resource or service you signed up for.
              Portal users receive system emails (sign-in links, notifications) only and
              are not added to marketing lists without separate opt-in.
            </p>
            <p>
              You can <strong>unsubscribe from marketing emails at any time</strong> by
              clicking the unsubscribe link in any marketing email we send.
            </p>

            {/* 11. Termination */}
            <h2>10. Termination of Portal Access</h2>
            <p>
              Portal access may be terminated or suspended:
            </p>
            <ul>
              <li>
                <strong>By you — account deletion.</strong> Go to{" "}
                <em>Settings &rarr; Data &amp; privacy</em> and follow the
                account-deletion prompt. Your account enters a 7-day grace
                period during which you can cancel from a banner in the app;
                after that, your account, financial data, and bank connections
                are permanently erased automatically.
              </li>
              <li>
                <strong>By you — subscription cancellation.</strong> Cancelling
                your subscription (Settings &rarr; Billing) ends access at the
                close of the current paid period. Your Plaid bank connections are
                revoked at that point to stop further data retrieval. Your data
                is <strong>not</strong> deleted on cancellation — your budget
                setup (including your budgeting method, categories or buckets,
                and targets), goals, and transaction history are retained so
                you can resubscribe at any time and pick up exactly where you
                left off. You may request deletion of your data at any time
                via account deletion (above) or by contacting{" "}
                <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
                Data is permanently erased only through account deletion.
              </li>
              <li>
                If you violate these Terms — including misuse of the portal,
                unauthorized access attempts, or conduct that poses a security risk.
                In serious cases we may terminate without notice and revoke Plaid
                access immediately.
              </li>
              <li>If the portal service is discontinued (reasonable notice provided).</li>
            </ul>
            <p>
              Upon termination, your financial data will be deleted in accordance with
              Section 8 of our Privacy Policy. We will provide reasonable notice before
              terminating access except in cases of Terms violations or security incidents.
            </p>

            {/* 10b. Compound app subscription (consumer billing) */}
            <h2>10b. Compound App Subscription &mdash; Automatic Renewal</h2>
            <p>
              <strong>Please read this section carefully.</strong> The
              Compound budgeting app at <code>/app</code> and the Compound
              for Coaches platform are sold on{" "}
              <strong>automatically renewing subscriptions</strong>. By
              clicking &ldquo;Subscribe,&rdquo; &ldquo;Start trial,&rdquo;
              or an equivalent button at checkout, you authorize Paddle, our
              Merchant of Record, to charge your selected payment method on a
              recurring basis at the price and cadence (monthly or annual)
              shown on the pricing page until you cancel. Paddle acts as the
              reseller and seller of record for the subscription, and its
              charge will appear on your statement.
            </p>

            <h3>Pricing, trial, and renewal cadence</h3>
            <p>
              The current price, billing cadence, and any introductory
              trial length are displayed on the{" "}
              <Link href="/pricing">pricing page</Link> and on the checkout
              screen before you confirm. Monthly plans renew every month on
              the same day; annual plans renew every twelve months on the
              same day. If you started on a free trial, your paid
              subscription begins automatically at the end of the trial at
              the price shown at signup.
            </p>

            <h3>How to cancel &mdash; one click, online</h3>
            <p>
              You can cancel your subscription at any time, online,
              <strong> without contacting support</strong>: open the app,
              go to <em>Settings &rarr; Billing</em>, and click
              &ldquo;Cancel subscription.&rdquo; Cancellation takes effect
              at the end of the current paid period; you retain access
              through that date and are not charged again. You may also
              email us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> to
              request cancellation in writing.
            </p>

            <h3>Renewal reminders</h3>
            <p>
              For <strong>annual subscriptions</strong>, we will send you a
              renewal reminder email between <strong>15 and 45 days</strong>{" "}
              before each automatic renewal. The reminder will identify
              the subscription, the renewal date and amount, and the
              one-click cancellation link. For monthly subscriptions, we
              do not send a per-cycle reminder, but every monthly charge
              is followed by an emailed receipt that includes the same
              cancellation link.
            </p>

            <h3>Refunds</h3>
            <p>
              Paddle acts as the authorised reseller and Merchant of Record for
              purchases of products supplied by Make It Compound LLC, and all
              refunds are processed by Paddle. This policy matches Paddle&apos;s
              Refund Policy, which forms part of the Paddle Buyer Terms and
              Conditions; if there is any inconsistency, the Paddle Buyer Terms
              and Conditions apply. Where local consumer-protection law gives you
              additional or non-waivable rights, the highest level of rights will
              always apply, and nothing in this policy limits your mandatory
              consumer rights. For any refund request or question, contact
              Paddle&apos;s buyer support at{" "}
              <a href="https://paddle.net" target="_blank" rel="noopener noreferrer">paddle.net</a>{" "}
              or email us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            <p><strong>Global refund policy.</strong></p>
            <ul>
              <li>
                Unless required by applicable law, all transactions are
                non-refundable and non-exchangeable.
              </li>
              <li>
                Paddle may issue refunds on a discretionary basis (see
                &ldquo;Discretionary refunds&rdquo; below) or where you exercise
                an applicable statutory withdrawal or refund right (see
                &ldquo;Country-specific rules&rdquo; below).
              </li>
              <li>
                Refunds will not be issued where there is evidence of fraud,
                refund abuse, or other manipulative behaviour.
              </li>
              <li>
                This policy does not affect your rights in relation to products
                which are not as described, faulty, or not fit for purpose.
              </li>
              <li>
                Refund requests must be made within the applicable statutory or
                discretionary period described below.
              </li>
              <li>
                If you receive a refund, access to the relevant product will
                cease.
              </li>
            </ul>

            <p>
              <strong>Country-specific rules.</strong> Where local
              consumer-protection laws grant unconditional withdrawal rights,
              those rights apply and override this policy. Each window below runs
              from the date of the transaction:
            </p>
            <ul>
              <li>
                <strong>European Union / EEA / Switzerland / United Kingdom
                &mdash; 14 days.</strong> Consumers have a 14-day statutory right
                to withdraw from certain digital content and service contracts
                and receive a full refund. This applies to one-off purchases and
                to the first payment of a subscription, but not to subsequent
                subscription payments. If you completed the transaction in the UK
                and have an annual subscription, a new 14-day period begins each
                time the subscription auto-renews for another year. If a
                subscription includes a free trial, a new 14-day period begins as
                soon as the free trial ends. The right to withdraw does not apply
                to digital content that has started to be downloaded, streamed,
                or otherwise used where you have given express consent to waive
                your withdrawal rights. To exercise this right, request a refund
                within 14 days of the transaction.
              </li>
              <li>
                <strong>Turkey / Israel &mdash; 14 days.</strong> Consumers have
                a 14-day statutory right to withdraw and receive a full refund.
                To exercise this right, request a refund within 14 days of the
                transaction.
              </li>
              <li>
                <strong>South Korea / Brazil / China &mdash; 7 days.</strong>{" "}
                Consumers have a 7-day unconditional right to cancel after
                delivery and receive a full refund. To exercise this right,
                request a refund within 7 days of the transaction.
              </li>
              <li>
                <strong>Canada &mdash; 7 days.</strong> Consumers have a 7-day
                unconditional right to cancel after delivery and receive a full
                refund. To exercise this right, request a refund within 7 days of
                the transaction.
              </li>
              <li>
                <strong>Singapore &mdash; 5 days.</strong> Consumers have a 5-day
                unconditional right to cancel after delivery or first access and
                receive a full refund. To exercise this right, request a refund
                within 5 days of the transaction.
              </li>
            </ul>

            <p>
              <strong>How to withdraw and request a refund.</strong> Use the
              &ldquo;View receipt&rdquo; or &ldquo;Manage subscription&rdquo;
              link in your transaction confirmation email, submit a request via
              the support link in your receipt or your account&apos;s billing
              page, or visit{" "}
              <a href="https://paddle.net" target="_blank" rel="noopener noreferrer">paddle.net</a>{" "}
              and select &ldquo;Request refund.&rdquo; If eligible, refunds are
              processed using the same payment method where possible and within
              14 days of approval of the request. If a transaction is not
              eligible for a refund, you may still cancel the subscription at any
              time to prevent future billing; the cancellation takes effect at
              the end of the current billing period.
            </p>

            <p>
              <strong>Refunds for technical or product defects.</strong> If you
              experience persistent technical issues or a material defect that
              prevents you from accessing the features or benefits as described,
              contact us first at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> to attempt
              to resolve the issue. If it cannot be resolved, contact
              Paddle&apos;s support team with details of the issue and any
              response received. Where there is evidence of a material technical
              or product defect, Paddle will issue a refund in accordance with
              applicable consumer-protection laws.
            </p>

            <p>
              <strong>Add-ons and one-time transactions.</strong> Add-ons linked
              to a main subscription (for example, sponsored client seats on a
              coach plan) expire when the main subscription ends, unless
              otherwise stated. Refund eligibility for add-ons and one-time
              transactions follows the same criteria as the main transaction,
              unless local law provides otherwise. Items that are delivered and
              fully accessible immediately may be non-refundable once delivered,
              except where required by law.
            </p>

            <p>
              <strong>Chargebacks and payment disputes.</strong> We encourage you
              to contact us or Paddle before raising a chargeback or a dispute
              with your bank, card issuer, or other payment provider. If you
              initiate a chargeback or payment reversal, access to the relevant
              product may be temporarily suspended while the matter is reviewed.
              On receipt of the chargeback or dispute, Paddle will provide the
              payment provider with payment details and, where relevant, your
              consent to waive statutory rights. This does not affect your lawful
              rights to dispute a charge under card-scheme or consumer-protection
              rules.
            </p>

            <p>
              <strong>Discretionary refunds.</strong> Paddle may, at its sole
              discretion, issue a refund if a request is submitted within 14 days
              of your transaction date. Submission of a request within this
              14-day period does not guarantee a refund. All requests are
              reviewed on a case-by-case basis, considering factors such as the
              nature of the product, the reason for the request, usage or
              consumption, and any applicable contractual terms; Paddle may
              approve a refund in full, approve a partial refund, or decline the
              request. Any discretionary refund is voluntary and does not create
              an obligation to provide refunds in the future.
            </p>

            <p>
              <strong>Updates.</strong> This policy may be updated from time to
              time; the version in effect at the time of your transaction governs
              that transaction.
            </p>

            <h3>Other terms</h3>
            <ul>
              <li>
                If a coach has paid for the Compound for Coaches platform
                while you are connected to them, your Compound app
                subscription is included for the duration of their
                subscription &mdash; you are not separately charged the
                consumer fee while connected.
              </li>
              <li>
                Failed payments enter a brief grace period during which
                portal access continues; if not resolved, the subscription
                is marked past-due and portal access is restricted to the
                billing page until payment succeeds.
              </li>
              <li>
                If we change the price of an existing subscription, we
                will notify you by email at least <strong>30 days</strong>{" "}
                before the new price takes effect; the new price will
                apply only to renewals occurring after the notice period
                ends and you may cancel before then to avoid the price
                change.
              </li>
            </ul>
            <p className="text-sm text-gray-600">
              <strong>California, New York, Oregon, North Carolina, and
              other jurisdictions with automatic-renewal laws:</strong>{" "}
              The disclosures in this Section 10b, together with the
              checkout-page summary you confirmed at signup and your
              emailed receipt, are intended to comply with the applicable
              automatic-renewal-law conspicuous-disclosure, acknowledgement,
              easy-cancellation, and renewal-reminder requirements
              (including California Bus. &amp; Prof. Code &sect;17602 and
              N.Y. Gen. Bus. Law &sect;527-a).
            </p>

            <h2>10c. Referral Program</h2>
            <p>
              Subscribers may be given a personal referral link to share
              with others. When a person who signs up through your referral
              link becomes a <strong>paying subscriber</strong> (their first
              successful paid charge &mdash; starting a free trial does not
              qualify), both you and the referred subscriber receive a
              one-time reward: <strong>one free month</strong> of the
              Compound app, applied by Paddle as a 100% discount on the next
              monthly renewal, or a one-twelfth discount on the next annual
              renewal. Rewards are applied automatically to the applicable
              subscription; they have <strong>no cash value</strong>, are
              non-transferable, cannot be exchanged or redeemed for money,
              and do not carry over if the subscription is cancelled before
              the discounted renewal occurs.
            </p>
            <ul>
              <li>
                One referral reward per referred person (and per household);
                referring yourself, creating duplicate or fictitious
                accounts, or misrepresenting your affiliation with Make It
                Compound is prohibited.
              </li>
              <li>
                Referral links may not be promoted through paid search
                advertising on our trademarks, bulk/unsolicited messaging,
                or coupon-aggregation sites. We may withhold or reverse
                rewards obtained in violation of these rules and may remove
                a participant from the program.
              </li>
              <li>
                We may require your subscription to be in good standing at
                the time a reward is granted.
              </li>
              <li>
                We may modify, suspend, or end the referral program at any
                time on a prospective basis; rewards already earned under
                the rules in effect when they were earned will be honored.
              </li>
            </ul>
            <p>
              A separate referral reward for coaches referring other coaches
              to the Compound for Coaches platform is described in Section
              13.4 below.
            </p>

            {/* 12. Limitation of Liability */}
            <h2>11. Disclaimer of Warranties &amp; Limitation of Liability</h2>

            <h3>11.1 Disclaimer of warranties</h3>
            <p>
              The Site, the client portal, and the Compound
              software are provided <strong>&ldquo;as is&rdquo; and
              &ldquo;as available&rdquo;</strong> without warranties of
              any kind, whether express, implied, or statutory. To the
              maximum extent permitted by law, Make It Compound disclaims
              all implied warranties, including warranties of
              merchantability, fitness for a particular purpose, title,
              and non-infringement. We make no warranty that the Site or
              portal will be error-free, uninterrupted, secure, or free
              of harmful components, or that any financial data displayed
              in the portal will be complete, accurate, or current.
            </p>

            <h3>11.2 Exclusion of indirect damages</h3>
            <p>
              To the fullest extent permitted by law, Make It Compound
              and its owners, officers, employees, and contractors shall
              not be liable for any{" "}
              <strong>indirect, incidental, special, consequential,
              exemplary, or punitive damages</strong>, or for any loss of
              profits, revenue, data, goodwill, or business opportunity,
              arising out of or related to your use of the Site, the
              portal, or the Compound software &mdash;
              including but not limited to:
            </p>
            <ul>
              <li>Financial losses resulting from decisions made based on our content or guidance</li>
              <li>Inaccurate or delayed financial data in the client portal</li>
              <li>Interruption or unavailability of the portal or bank connection services</li>
              <li>Unauthorized access to your account due to actions outside our reasonable control</li>
            </ul>

            <h3>11.3 Aggregate liability cap</h3>
            <p>
              Subject to Section 11.4 below, our total cumulative liability
              arising out of or related to your use of the Site, Compound,
              or Compound for Coaches
              shall not exceed the greater of (i) the total fees you have
              paid to Make It Compound in the{" "}
              <strong>twelve (12) months</strong> preceding the event
              giving rise to the claim, or (ii) <strong>USD&nbsp;$100</strong>.
            </p>

            <h3>11.4 Carve-outs</h3>
            <p>
              The exclusions and limitations in Sections 11.2 and 11.3 do{" "}
              <strong>not</strong> apply to: (a) liability arising from
              our gross negligence or willful misconduct; (b) our
              indemnification obligations expressly set forth in these
              Terms; (c) liability that cannot be limited or excluded
              under applicable law (including consumer-protection
              statutes, product-liability law, or laws governing
              fraudulent misrepresentation); or (d) your obligation to
              pay fees due to us.
            </p>

            <h3>11.5 Allocation of risk</h3>
            <p>
              You acknowledge that the pricing of our services reflects
              the allocation of risk set out in this Section 11 and that
              the limitations and exclusions are a fundamental basis of
              the bargain between you and us. The limitations and
              exclusions in this Section 11 will apply even if a limited
              remedy fails of its essential purpose.
            </p>

            {/* 13. Governing Law / Disputes */}
            <h2>12. Governing Law &amp; Dispute Resolution</h2>

            <h3>12.1 Governing law</h3>
            <p>
              These Terms and any dispute arising out of or related to
              these Terms, the Site, the portal, or our services are
              governed by the laws of the State of{" "}
              <strong>Minnesota</strong>, without regard to its conflict-
              of-laws principles. The U.N. Convention on Contracts for the
              International Sale of Goods does not apply.
            </p>

            <h3>12.2 Informal dispute resolution first</h3>
            <p>
              Before filing a claim, you agree to attempt to resolve the
              dispute informally by emailing{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with
              a description of the dispute and the relief sought. We will
              attempt in good faith to resolve the matter within thirty
              (30) days. If the dispute is not resolved within that period,
              either party may proceed under Section 12.3.
            </p>

            <h3>12.3 Binding individual arbitration</h3>
            <p>
              <strong>Please read this Section carefully. It affects your
              legal rights, including your right to file a lawsuit in
              court.</strong>{" "}
              Except for the carve-outs in Section 12.6, you and Make It
              Compound agree that any dispute, claim, or controversy
              arising out of or related to these Terms or our services
              will be resolved by{" "}
              <strong>binding individual arbitration</strong>{" "}
              administered by the American Arbitration Association
              (&ldquo;AAA&rdquo;) under its Consumer Arbitration Rules,
              as modified by these Terms. The arbitration will be conducted
              by a single arbitrator. The seat of arbitration is
              Minneapolis, Minnesota; you may elect to attend the hearing
              by video, telephone, or, if the amount in controversy is
              under $10,000, on the basis of written submissions only.
              The arbitrator may award the same individual relief
              available in court, including injunctive relief tailored to
              you. Judgment on the award may be entered in any court of
              competent jurisdiction. The Federal Arbitration Act governs
              the interpretation and enforcement of this Section.
            </p>

            <h3>12.4 Class-action &amp; jury-trial waiver</h3>
            <p>
              <strong>You and Make It Compound agree that each may bring
              claims against the other only on an individual basis and
              not as a plaintiff or class member in any class,
              consolidated, or representative action.</strong>{" "}
              The arbitrator may not consolidate more than one
              person&apos;s claims and may not preside over any form of
              class proceeding. <strong>You and Make It Compound waive
              the right to a trial by jury.</strong>{" "}
              If this class-action waiver is found unenforceable as to a
              particular claim, that claim (and only that claim) will be
              severed from arbitration and brought in the courts
              identified in Section 12.7; the remainder of this Section
              12 will remain in force.
            </p>

            <h3>12.5 30-day right to opt out of arbitration</h3>
            <p>
              You may opt out of the arbitration agreement and
              class-action waiver in Sections 12.3 and 12.4 by emailing{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>{" "}
              with the subject line &ldquo;Arbitration Opt-Out&rdquo; and
              your account email within <strong>30 days</strong> of first
              accepting these Terms (or of a material amendment to this
              Section 12). Opting out has no effect on any other provision
              of these Terms.
            </p>

            <h3>12.6 Carve-outs</h3>
            <p>
              Notwithstanding Sections 12.3 and 12.4, either party may:
              (a) bring an individual action in <strong>small-claims
              court</strong> for any dispute within that court&apos;s
              jurisdiction, so long as the action remains in that court
              and on an individual basis; (b) seek injunctive or other
              equitable relief in court to prevent actual or threatened
              infringement, misappropriation, or violation of intellectual
              property or confidentiality rights; and (c) participate in a
              public-enforcement action where a private waiver of that
              right is unenforceable under applicable law.
            </p>

            <h3>12.7 Forum for non-arbitrable claims</h3>
            <p>
              Any claim that, under Section 12.6 or applicable law, is not
              subject to arbitration shall be brought exclusively in the
              state or federal courts located in <strong>Hennepin County,
              Minnesota</strong>, and you consent to personal jurisdiction
              and venue there.
            </p>

            <h3>12.8 One-year limitations period</h3>
            <p>
              To the extent permitted by applicable law, any claim
              arising out of or related to these Terms or our services
              must be filed within <strong>one (1) year</strong> after
              the cause of action accrues; otherwise the claim is
              permanently barred.
            </p>

            {/* 13. Coach Agreement — the legally binding terms a coach accepts at signup */}
            <h2 id="coach-agreement">13. Coach Agreement</h2>
            <p>
              <strong>
                This Section 13 is the &ldquo;Coach Agreement.&rdquo; If you sign up via{" "}
                <code>/coaches/apply</code>, the checkbox you tick at signup
                records your acceptance of these terms as the legally binding
                agreement governing your use of Compound for Coaches. The
                current version is{" "}
                <span className="font-mono">{COACH_AGREEMENT_VERSION}</span>.
              </strong>
            </p>
            <p>
              Compound for Coaches is our paid B2B platform for financial
              coaches, advisors, and planners. Access is granted following an
              application review by our team; we may decline any application
              at our sole discretion. Once approved, we may suspend or revoke
              a coach&apos;s access at any time for cause, including but not
              limited to: violating these Terms, misusing client data,
              providing financial advice outside the scope of coaching as
              defined below, or any conduct that creates a security or
              compliance risk to our platform or other coaches&apos; clients.
            </p>

            <h3>13.1 Coach responsibilities and warranties</h3>
            <p>
              By accepting this Coach Agreement, you represent, warrant, and
              agree that you will:
            </p>
            <ul>
              <li>
                <strong>Provide coaching only.</strong> You will provide financial
                <em> coaching </em>only — not regulated financial advice,
                discretionary investment management, securities recommendations,
                tax preparation, or legal counsel — unless you are separately
                and properly licensed for those activities and operate that
                practice independently of this platform.
              </li>
              <li>
                <strong>No fiduciary representation from the platform.</strong>{" "}
                You will not represent to clients, in marketing, on{" "}
                <code>/c/&lt;slug&gt;</code> landing pages, or anywhere else,
                that Make It Compound is a fiduciary, registered investment
                advisor, broker-dealer, or licensed advisor in any
                jurisdiction.
              </li>
              <li>
                <strong>Authority to coach.</strong> You hold any certifications,
                licences, or registrations that you publicly claim, and you have
                the legal authority in your jurisdiction to provide financial
                coaching services for compensation.
              </li>
              <li>
                <strong>Client data — purpose limitation.</strong> You will
                access and use client data exclusively to inform the coaching
                relationship with that specific client. You will not use
                aggregated or de-identified client data for any commercial
                purpose without our prior written consent.
              </li>
              <li>
                <strong>No export without consent.</strong> You will not
                export, copy, screenshot, transmit, or republish client
                financial data outside the platform — including via the
                compliance-export PDF or session-snapshot PDF — except as
                required for your professional compliance file or with the
                client&apos;s explicit written consent. The compliance export
                is provided for your professional record-keeping, not
                redistribution.
              </li>
              <li>
                <strong>Confidentiality of session notes.</strong> Coach-private
                session notes are encrypted at rest and visible only to you.
                You will keep their contents confidential and will not disclose
                them to third parties absent a court order, a legal obligation,
                or the affected client&apos;s explicit written consent.
              </li>
              <li>
                <strong>Security incident notification.</strong> You will
                notify us at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>{" "}
                within 72 hours of discovering any actual or reasonably suspected
                security incident affecting any client&apos;s data accessed
                through the platform — including but not limited to credential
                compromise, unauthorised access to your coach account, or loss
                of a device with an active session.
              </li>
              <li>
                <strong>Legal compliance.</strong> You will comply with all laws
                applicable to you in your jurisdiction governing financial
                coaching, advertising of financial services, consumer-data
                handling, and (where relevant) consumer-protection and
                anti-discrimination law.
              </li>
              <li>
                <strong>Content you author.</strong> You are solely responsible
                for the content of your public profile page, slug-based landing
                page, action items, messages, goal proposals, session notes,
                custom budgeting framework (template name, bucket names,
                descriptions, and example transactions), and all other content
                you author on the platform. You warrant
                that this content does not infringe any third party&apos;s
                rights, is not defamatory, and does not violate any law.
              </li>
              <li>
                <strong>Custom budgeting frameworks.</strong> If you define a
                custom budgeting framework, your bucket names, descriptions,
                and example transactions are copied into each assigned
                client&apos;s setup and are used — including by the
                platform&apos;s AI features — to categorize that client&apos;s
                transactions and to generate summaries the client and you both
                see. You are responsible for keeping your framework&apos;s
                structure and descriptions appropriate for that use. Edits to
                your live framework do not change existing clients&apos;
                setups unless you explicitly update a client&apos;s setup.
              </li>
              <li>
                <strong>Method assignment and resets.</strong> Assigning or
                resetting a client&apos;s budgeting methodology restructures
                how that client&apos;s budget is organized. Use it only in the
                context of the coaching relationship; the platform archives
                (never deletes) the client&apos;s previous setup and records
                every method change.
              </li>
              <li>
                <strong>No misrepresentation of results.</strong> You will not
                claim or imply guaranteed financial outcomes, specific returns,
                or specific timelines for any client, on the platform or in
                marketing that links to it.
              </li>
            </ul>

            <h3>13.2 Platform access model — read-only by design</h3>
            <p>
              The platform grants coaches <strong>read-only</strong> access to
              connected clients&apos; financial data. Coaches cannot
              initiate transactions, move money, change client settings, link
              or unlink bank accounts, or alter a client&apos;s underlying
              financial records through the platform. The one structural
              exception is budget methodology: a coach may assign or reset a
              connected client&apos;s budgeting method (Section 13.1), which
              archives — never deletes — the client&apos;s previous setup.
              The action items, goal
              proposals, and messages you send to a client are independent
              records on top of the client&apos;s data; the client must
              accept goal proposals, mark action items complete, etc. on
              their own. You acknowledge that you have no custodial or
              fiduciary relationship with the client by virtue of the
              platform.
            </p>

            <h3>13.3 Client data &mdash; joint roles</h3>
            <p>
              Make It Compound and the coach act as{" "}
              <strong>independent controllers</strong> with respect to
              client data accessed through the platform, each for the
              purposes for which it determines the means of processing
              (subject, where GDPR or UK GDPR applies, to a joint-controller
              analysis under Art. 26): Make It Compound determines the
              means and purposes of operating the platform itself, including
              authentication, sync, storage, and security; the coach
              determines the means and purposes of the coaching engagement
              and how client data is interpreted, recorded in session
              notes, and used in coach-authored content (action items,
              messages, goal proposals).
            </p>
            <p>
              Make It Compound collects client data directly from each
              client under the consents and lawful bases described in our{" "}
              <a href="/privacy">Privacy Policy</a>, and provides the
              coach with view access subject to the client&apos;s
              affirmative connection. We will process client data only as
              needed to provide the platform, comply with law, and protect
              platform security; we will not sell, license, or use client
              data for advertising. Where your professional regulator or
              applicable law (including GDPR Art. 28 or a U.S. state
              privacy law) requires a formal Data Processing Agreement,
              Business Associate Addendum, or joint-controller arrangement
              for the client data you handle through the platform, email{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> to
              request one &mdash; this Coach Agreement is not, by itself,
              that addendum.
            </p>

            <h3>13.4 Subscription, billing, and client limits</h3>
            <p>
              Compound for Coaches is sold on three monthly subscription
              tiers (Starter $79 / Growth $159 / Pro $299) which set the
              maximum number of clients a coach may have actively connected
              at any one time. Each tier includes an allotment of sponsored
              client seats (Starter 10 / Growth 30 / Pro 50): a sponsored
              seat covers a connected client&apos;s consumer subscription so
              that client is not billed the consumer fee while the
              sponsorship is active. Additional sponsored seats beyond the
              allotment are billed per seat at the rate shown on the pricing
              page. Plans renew
              automatically until cancelled. Paddle is our Merchant of Record
              and seller of record for coach subscriptions; you authorise
              charges and manage your payment method through the Paddle-hosted
              billing portal. Refunds for coach subscriptions are processed by
              Paddle and governed by the same Refunds policy set out in Section
              10b above (and by Paddle&apos;s Buyer Terms): unless required by
              applicable law, charges are non-refundable, with discretionary and
              statutory refunds handled as described there. Your own Compound app is included for the
              duration of an active subscription — you are not billed the
              consumer fee separately while your coach subscription is
              active.
            </p>
            <p>
              <strong>Coach referrals.</strong> Coaches may be given a
              personal referral link to share with other coaches. When a
              coach who applies through your referral link becomes a paying
              Compound for Coaches subscriber (their first successful paid
              charge &mdash; a trial does not qualify), both coaches receive
              a one-time reward of one free month, applied by Paddle as a
              100% discount on the next monthly renewal of each coach&apos;s
              own subscription. The conditions in Section 10c &mdash;
              including the no-cash-value, anti-abuse, good-standing, and
              program-modification terms &mdash; apply equally to coach
              referral rewards.
            </p>

            <h3>13.5 Effect of cancellation, suspension, and termination</h3>
            <p>
              If a coach cancels or fails to pay their subscription, then when
              the subscription ends the coach loses access to the coach
              dashboard, all coach&harr;client connections are closed, and each
              affected client is notified by email. Connected clients&apos;
              accounts are not otherwise affected — clients retain their own
              data and may connect to a different coach. A returning coach may
              re-invite previous clients; each client chooses whether to
              reconnect. Coach-private session notes are retained on the
              platform for 90 days after cancellation (so a returning coach can
              resume their work) and are then removed from the platform and
              moved to encrypted cold storage, retained there only for legal
              and compliance purposes. If a <strong>client</strong> disconnects
              from a coach, the coach&apos;s private session notes about that
              client are not automatically deleted — they are the coach&apos;s
              own professional records. The coach retains those notes subject
              to the confidentiality obligations in Section 13.1. We may immediately suspend an account on
              reasonable suspicion of a breach of Section 13.1 pending
              investigation.
            </p>

            <h3>13.6 Limits of coaching services and disclaimers</h3>
            <p>
              Compound for Coaches is a software platform; coaches operate
              as independent providers and not as agents, employees, or
              representatives of Make It Compound. Make It Compound is not
              a party to the coaching agreement between you and your client
              and disclaims any responsibility for the content or outcome of
              that engagement. Nothing on the platform constitutes
              investment, tax, or legal advice from Make It Compound to you
              or to your clients. To the fullest extent permitted by law,
              you will indemnify and hold harmless Make It Compound from any
              claim arising out of your coaching services, your statements
              to clients, or your use of client data, except to the extent
              caused by our own gross negligence or wilful misconduct.
            </p>

            <h3>13.7 Changes to this Coach Agreement</h3>
            <p>
              We may revise this Coach Agreement from time to time. The
              current version identifier is shown at the top of this page
              and stored against your acceptance record. When we make
              material changes we will bump the version identifier and
              notify active coaches by email; if you do not accept the new
              version within a reasonable window, we may suspend your
              coach access until you do.
            </p>

            <h3>13.8 Acceptance and acceptance record</h3>
            <p>
              <strong>
                By clicking &ldquo;I agree,&rdquo; &ldquo;Sign Up as a
                Coach,&rdquo; or an equivalent button at <code>/coaches/apply</code>{" "}
                (or in any later in-app re-acceptance flow), you confirm
                that you have read, understood, and agree to be bound by
                this Coach Agreement, version{" "}
                <span className="font-mono">{COACH_AGREEMENT_VERSION}</span>,
                together with the rest of these Terms and the{" "}
                <Link href="/privacy">Privacy Policy</Link>.
              </strong>{" "}
              We record the version identifier, your account identifier,
              the timestamp, and the IP address from which acceptance was
              submitted as evidence of your assent.
            </p>

            {/* 14. Miscellaneous */}
            <h2>14. General Provisions</h2>

            <h3>14.1 Entire agreement</h3>
            <p>
              These Terms (together with the Privacy Policy, Cookie
              Policy, and any order form, checkout-page disclosures, or
              additional terms expressly referenced) constitute the
              entire agreement between you and Make It Compound regarding
              the Site and our services and supersede all prior
              agreements and understandings.
            </p>

            <h3>14.2 Severability</h3>
            <p>
              If any provision of these Terms is held invalid, illegal, or
              unenforceable, the remaining provisions remain in full force
              and effect, and the invalid provision will be modified only
              to the minimum extent necessary to render it enforceable
              while preserving its intent.
            </p>

            <h3>14.3 No waiver</h3>
            <p>
              Our failure to enforce any provision of these Terms is not a
              waiver of our right to enforce it later. A waiver of any
              breach is not a waiver of any subsequent breach.
            </p>

            <h3>14.4 Assignment</h3>
            <p>
              You may not assign or transfer these Terms or any of your
              rights or obligations under them without our prior written
              consent. Make It Compound may assign these Terms, in whole
              or in part, to an affiliate or to a successor in connection
              with a merger, acquisition, financing, corporate
              reorganization, or sale of substantially all of its assets,
              on notice to you. These Terms bind and benefit the parties
              and their respective successors and permitted assigns.
            </p>

            <h3>14.5 Force majeure</h3>
            <p>
              Neither party will be liable for any failure or delay in
              performance to the extent caused by events beyond its
              reasonable control, including acts of God, war, terrorism,
              civil unrest, labor disputes, government action, internet
              or telecommunications outages, third-party service-provider
              failures (including Plaid, Paddle, Supabase, or Cloudflare),
              cyber-attacks, or natural disasters. This Section does not
              excuse your obligation to pay fees due.
            </p>

            <h3>14.6 Notices</h3>
            <p>
              We may give you notice by email to the address associated
              with your account, by in-app message, or by posting on the
              Site. You consent to receive notices from us electronically.
              Notices to us must be sent by email to{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and
              are deemed delivered when we acknowledge receipt.
            </p>

            <h3>14.7 Electronic signatures &amp; records (E-SIGN / UETA)</h3>
            <p>
              You consent to the use of electronic records and electronic
              signatures in connection with these Terms and our services
              under the U.S. Electronic Signatures in Global and National
              Commerce Act and the Uniform Electronic Transactions Act
              (UETA). You may withdraw this consent by closing your
              account, but doing so will end your ability to use our
              services. You may obtain a paper copy of any electronic
              record by emailing us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>; we
              may charge a reasonable fee for paper copies.
            </p>

            <h3>14.8 Export and sanctions</h3>
            <p>
              You represent that you are not located in a country subject
              to a U.S. Government embargo or designated as a
              terrorist-supporting country, and that you are not on any
              U.S. Government list of prohibited or restricted parties.
              You will not use the Site or our services in violation of
              U.S. export-control or sanctions laws.
            </p>

            <h3>14.9 Survival</h3>
            <p>
              The following Sections survive termination of these Terms:
              5 (Financial Data and Portal Content, including 5.1 AI Features), 8 (Intellectual
              Property) including any license granted to us under 8.1, 11
              (Disclaimer &amp; Limitation of Liability), 12 (Governing
              Law &amp; Dispute Resolution), 13.6 (indemnification by
              coaches), and 14 (General Provisions).
            </p>

            <h3>14.10 Headings &amp; interpretation</h3>
            <p>
              Section headings are for convenience and do not affect
              interpretation. &ldquo;Including&rdquo; means &ldquo;including
              without limitation.&rdquo;
            </p>

            {/* 15. Changes to These Terms */}
            <h2>15. Changes to These Terms</h2>
            <p>
              We may update these Terms &amp; Conditions at any time. When we do, we
              will revise the &ldquo;Last updated&rdquo; date at the top of this page.
              For material changes, we will make reasonable efforts to notify portal
              users by email. Your continued use of the Site or portal after any changes
              are posted constitutes your acceptance of the updated Terms.
            </p>

            {/* 16. Contact */}
            <h2>16. Contact Us</h2>
            <p>
              If you have questions about these Terms &amp; Conditions, please contact us:
            </p>
            <p>
              <strong>Make It Compound LLC</strong>
              <br />
              Email:{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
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
            <Link href="/privacy" className="hover:text-brand-green transition-colors">
              Privacy Policy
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
