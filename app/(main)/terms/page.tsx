import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/terms" },
  title: "Terms & Conditions",
  description:
    "Terms and conditions governing your use of Make It Compound — including the client portal, coaching services, and bank connection features.",
};

import { TERMS_VERSION, COACH_AGREEMENT_VERSION } from "@/lib/legal/versions";

const LAST_UPDATED = "May 26, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";

export default function Terms() {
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
          <h1 className="text-3xl font-bold text-brand-black">Terms &amp; Conditions</h1>
          <p className="text-slate-500 text-sm mt-2">
            Last updated: {LAST_UPDATED}{" "}
            <span className="text-slate-400">· Terms version {TERMS_VERSION} · Coach Agreement version {COACH_AGREEMENT_VERSION}</span>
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
              By accessing or using <a href="https://makeitcompound.com">makeitcompound.com</a>{" "}
              (the &ldquo;Site&rdquo;), logging into the client portal, purchasing our courses,
              or engaging our coaching services, you agree to be bound by these Terms &amp;
              Conditions (&ldquo;Terms&rdquo;). If you do not agree to these Terms, please do
              not use the Site, the portal, or our services.
            </p>
            <p>
              These Terms apply to all visitors, newsletter subscribers, course students,
              coaching clients, and client portal users. We reserve the right to update these
              Terms at any time — see Section 13 for details.
            </p>

            {/* 2. About Our Services */}
            <h2>2. About Our Services</h2>
            <p>
              Make It Compound provides financial coaching, educational content, online
              courses, free resources, and — for active coaching clients — a private client
              portal that includes personal financial dashboards, budgeting tools, goal
              tracking, and bank account connectivity.
            </p>
            <p>
              <strong>
                We are a financial coaching service, not a licensed financial advisor,
                registered investment advisor, CPA, or attorney.
              </strong>{" "}
              Nothing on this Site, in our courses, communicated during coaching sessions,
              or displayed in the client portal constitutes legal, tax, accounting, or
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
              The client portal is available only to individuals who have received an
              invitation from Make It Compound. Access is tied to an active coaching
              relationship. Portal access may be removed at the end of a coaching
              engagement or at our discretion (see Section 11 — Termination).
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
              management and coaching relationship. You agree <strong>not</strong> to:
            </p>
            <ul>
              <li>Share your portal access with any other person</li>
              <li>Use the portal for any commercial, business, or third-party purpose</li>
              <li>Attempt to access any other user&apos;s data</li>
              <li>Probe, scan, or test the security of the portal</li>
              <li>Introduce malicious code, scripts, or automated bots</li>
              <li>Reverse-engineer, copy, or redistribute any part of the portal software</li>
              <li>Use the portal in any way that violates applicable law</li>
            </ul>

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
              <li>Retain your bank data after you disconnect your accounts or your portal access ends</li>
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

            {/* 6. Coaching Services */}
            <h2>6. Coaching Services</h2>

            <h3>Booking</h3>
            <p>
              Coaching sessions are booked through Calendly. By booking a session, you
              agree to{" "}
              <a href="https://calendly.com/terms" target="_blank" rel="noopener noreferrer">
                Calendly&apos;s Terms of Service
              </a>{" "}
              in addition to these Terms. A session is confirmed only after you receive
              a calendar confirmation email.
            </p>

            <h3>Payment</h3>
            <p>
              Coaching services are invoiced directly via email. Payment is due before
              or at the time of service unless otherwise agreed in writing. We reserve
              the right to withhold services until payment is received.
            </p>

            <h3>Cancellations &amp; Rescheduling</h3>
            <p>
              We require at least <strong>24 hours&apos; notice</strong> to reschedule
              or cancel a coaching session. Requests received with less than 24 hours&apos;
              notice may result in forfeiture of that session.
            </p>

            <h3>Results Disclaimer</h3>
            <p>
              Financial results from coaching are not guaranteed. Outcomes depend on
              each client&apos;s effort, circumstances, starting financial position,
              and consistency of implementation. Testimonials shared on this Site
              represent individual experiences and are not a guarantee of similar
              results for any other person.
            </p>

            {/* 8. Free Resources */}
            <h2>7. Free Resources</h2>
            <p>
              Free downloads, including the Family Budget Starter Kit and any other
              templates, guides, or checklists offered on this Site, are provided for
              your personal, non-commercial use only. You may not resell, redistribute,
              or publish these materials as your own without our written permission.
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
              graphics, logos, videos, course materials, blog posts, free downloads,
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
                <strong>By you, from within the app.</strong> Go to{" "}
                <em>Settings &rarr; Data &amp; privacy</em> and follow the
                account-deletion prompt. Your account enters a 7-day grace
                period during which you can cancel from a banner in the app;
                after that, your account, financial data, and bank
                connections are permanently erased automatically.
              </li>
              <li>At the end of an active coaching engagement.</li>
              <li>
                If you violate these Terms — including misuse of the portal, unauthorized
                access attempts, or conduct that poses a security risk.
              </li>
              <li>If the portal service is discontinued.</li>
            </ul>
            <p>
              Upon termination, your financial data will be deleted in accordance with
              Section 8 of our Privacy Policy. We will provide reasonable notice before
              terminating access except in cases of Terms violations or security incidents.
            </p>

            {/* 10b. Compound app subscription (consumer billing) */}
            <h2>10b. Compound App Subscription</h2>
            <p>
              The Compound budgeting app at <code>/app</code> is offered on a
              paid subscription with a free trial. Current trial length and
              pricing are displayed on the pricing page; you authorize all
              charges through Stripe (our payment processor) at signup or
              when you upgrade from trial. Subscription details:
            </p>
            <ul>
              <li>
                Plans renew automatically until cancelled. You can cancel
                from <em>Settings &rarr; Billing</em> at any time;
                cancellation takes effect at the end of the current paid
                period, and you retain access through that date.
              </li>
              <li>
                Subscription fees are non-refundable except where required
                by law.
              </li>
              <li>
                If a coach has paid for the Compound for Coaches platform
                while you are connected to them, your Compound app
                subscription is included for the duration of their
                subscription — you do not pay separately while connected.
              </li>
              <li>
                Failed payments enter a brief grace period during which
                portal access continues; if not resolved, the subscription
                is marked past-due and portal access is restricted to the
                billing page until payment succeeds.
              </li>
            </ul>

            {/* 12. Limitation of Liability */}
            <h2>11. Limitation of Liability</h2>
            <p>
              To the fullest extent permitted by law, Make It Compound and its owner
              shall not be liable for any indirect, incidental, special, consequential,
              or punitive damages arising out of or related to your use of this Site,
              the client portal, our courses, or our coaching services — including but
              not limited to:
            </p>
            <ul>
              <li>Financial losses resulting from decisions made based on our content or guidance</li>
              <li>Inaccurate or delayed financial data in the client portal</li>
              <li>Interruption or unavailability of the portal or bank connection services</li>
              <li>Unauthorized access to your account due to actions outside our reasonable control</li>
            </ul>
            <p>
              In all cases, our total liability to you shall not exceed the total fees
              you have paid to Make It Compound in the <strong>three months</strong>{" "}
              preceding the claim.
            </p>
            <p>
              You use this Site, the portal, and our services at your own risk. We make
              no warranty that the Site or portal will be error-free, uninterrupted, or
              free of harmful components.
            </p>

            {/* 13. Governing Law */}
            <h2>12. Governing Law</h2>

            <p>
              Any disputes arising from these Terms or your use of the Site shall be
              resolved through good-faith negotiation. If negotiation fails, disputes
              shall be subject to the exclusive jurisdiction of the courts located in
              Minnesota.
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
              coaches, advisors, and planners. Account creation is self-serve;
              we may suspend or revoke a coach&apos;s access at any time for
              cause, including but not limited to: violating these Terms,
              misusing client data, providing financial advice outside the
              scope of coaching as defined below, or any conduct that creates
              a security or compliance risk to our platform or other coaches&apos;
              clients.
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
                and all other content you author on the platform. You warrant
                that this content does not infringe any third party&apos;s
                rights, is not defamatory, and does not violate any law.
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
              financial records through the platform. The action items, goal
              proposals, and messages you send to a client are independent
              records on top of the client&apos;s data; the client must
              accept goal proposals, mark action items complete, etc. on
              their own. You acknowledge that you have no custodial or
              fiduciary relationship with the client by virtue of the
              platform.
            </p>

            <h3>13.3 Client data — our role as data processor</h3>
            <p>
              For client data displayed in your dashboard, you act as the
              <em> data controller </em>in relation to your coaching
              engagement with that client (your agreement with the client
              defines your obligations to them); Make It Compound acts as a
              <em> data processor </em>handling that data on your behalf to
              the extent it is surfaced to you through the platform. We will
              process client data only as needed to provide the platform,
              comply with law, and protect platform security. We will not
              sell, license, or use client data for advertising. Our security
              practices for that data are described in our{" "}
              <a href="/privacy">Privacy Policy</a>. If your jurisdiction
              requires a formal Data Processing Agreement or BAA-style
              addendum for the client data you handle through the platform,
              contact{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> to
              request one — this Coach Agreement does not by itself
              constitute that addendum.
            </p>

            <h3>13.4 Subscription, billing, and client limits</h3>
            <p>
              Compound for Coaches is sold on three monthly subscription
              tiers (Starter $49 / Growth $99 / Pro $199) which set the
              maximum number of clients a coach may have actively connected
              at any one time. Plans renew automatically until cancelled. We
              use Stripe as our payment processor; you authorise charges via
              the Stripe Customer Portal. Subscription fees are non-refundable
              except where required by law. Your own Compound app is included
              for the duration of an active subscription — you are not billed
              the consumer fee separately while your coach subscription is
              active.
            </p>

            <h3>13.5 Effect of cancellation, suspension, and termination</h3>
            <p>
              If a coach cancels or fails to pay their subscription, the coach
              loses access to the coach dashboard but their connected
              clients&apos; accounts are not affected — clients retain their
              own data and may connect to a different coach. Coach-private
              session notes are retained for a minimum of 90 days after
              cancellation (so a returning coach can resume their work) and
              are then permanently deleted unless we have a legal obligation
              to retain them longer. We may immediately suspend an account on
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

            {/* 14. Changes to These Terms */}
            <h2>14. Changes to These Terms</h2>
            <p>
              We may update these Terms &amp; Conditions at any time. When we do, we
              will revise the &ldquo;Last updated&rdquo; date at the top of this page.
              For material changes, we will make reasonable efforts to notify portal
              users by email. Your continued use of the Site or portal after any changes
              are posted constitutes your acceptance of the updated Terms.
            </p>

            {/* 15. Contact */}
            <h2>15. Contact Us</h2>
            <p>
              If you have questions about these Terms &amp; Conditions, please contact us:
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
            <Link href="/privacy" className="hover:text-brand-green transition-colors">
              Privacy Policy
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
