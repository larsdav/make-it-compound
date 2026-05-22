import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/terms" },
  title: "Terms & Conditions",
  description:
    "Terms and conditions governing your use of Make It Compound — including the client portal, coaching services, and bank connection features.",
};

const LAST_UPDATED = "May 22, 2026";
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
          <p className="text-slate-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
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

            <h3>Account security</h3>
            <p>
              You are responsible for maintaining the confidentiality of your account.
              The portal uses magic-link email authentication — never share a sign-in link
              with anyone. Notify us immediately at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> if you suspect
              unauthorized access to your account.
            </p>

            <h3>Acceptable use</h3>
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

            <h3>How it works</h3>
            <p>
              When you connect a bank account, you are redirected to a secure Plaid-hosted
              interface where you authenticate directly with your bank. Make It Compound
              does not receive or store your bank username, password, or full account
              numbers at any time. Plaid provides us with a limited-access token that
              allows retrieval of account balances and transaction history for display in
              your portal.
            </p>

            <h3>Data usage limitations</h3>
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

            {/* 13. Compound for Coaches — B2B platform */}
            <h2>13. Compound for Coaches</h2>
            <p>
              Compound for Coaches is our paid B2B platform for approved financial
              coaches. Acceptance into the platform is at our sole discretion and
              requires submission of the application at <code>/coaches/apply</code>.
              We may refuse, suspend, or revoke a coach&apos;s access at any time for
              cause, including but not limited to: violating these Terms, misusing
              client data, or providing financial advice outside the scope of
              coaching as defined below.
            </p>

            <h3>13.1 Approved coaches&apos; responsibilities</h3>
            <p>
              By accepting these Terms as a coach you confirm that you will:
            </p>
            <ul>
              <li>Provide coaching services only — not regulated financial advice,
                  investment management, tax preparation, or legal counsel — unless
                  separately and properly licensed.</li>
              <li>Use client data exclusively to inform the coaching relationship.</li>
              <li>Never share, export, or republish client financial data outside the
                  platform without that client&apos;s explicit written consent.</li>
              <li>Maintain confidentiality of all coach-private session notes; not
                  disclose contents to third parties.</li>
              <li>Notify us promptly if you suspect a security incident affecting any
                  client&apos;s data.</li>
              <li>Comply with applicable laws in your jurisdiction governing financial
                  coaching and consumer-data handling.</li>
            </ul>

            <h3>13.2 Subscription and billing</h3>
            <p>
              Compound for Coaches is sold on three monthly subscription tiers
              (Starter $49 / Growth $99 / Pro $199) which set the maximum number of
              clients a coach may have actively connected at any one time. Plans
              renew automatically until cancelled. We use Stripe as our payment
              processor; you authorise charges via the Stripe Customer Portal.
              Subscription fees are non-refundable except where required by law.
            </p>

            <h3>13.3 Effect of cancellation</h3>
            <p>
              If a coach cancels or fails to pay their subscription, the coach loses
              access to the coach dashboard but their connected clients&apos; accounts
              are not affected. Coach-private session notes are retained for a
              minimum of 90 days after cancellation and are then permanently deleted
              unless we have a legal obligation to retain them longer.
            </p>

            <h3>13.4 Limits of coaching services</h3>
            <p>
              Compound for Coaches is a software platform; coaches operate as
              independent providers and not as agents, employees, or representatives
              of Make It Compound. Nothing on the platform constitutes investment,
              tax, or legal advice. Coaches are solely responsible for the content
              of their coaching engagements with clients.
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
            <Link href="/book" className="hover:text-brand-green transition-colors">
              Book a Call
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
