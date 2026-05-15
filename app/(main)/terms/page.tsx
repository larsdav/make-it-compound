import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/terms" },
  title: "Terms & Conditions",
  description:
    "Terms and conditions governing your use of Make It Compound and its coaching, course, and educational services.",
};

const LAST_UPDATED = "May 13, 2026";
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
              (the &ldquo;Site&rdquo;), purchasing our courses, or engaging our coaching
              services, you agree to be bound by these Terms &amp; Conditions. If you
              do not agree to these terms, please do not use the Site or our services.
            </p>
            <p>
              These terms apply to all visitors, subscribers, course students, and
              coaching clients. We reserve the right to update these terms at any time —
              see Section 10 for details.
            </p>

            {/* 2. About Our Services */}
            <h2>2. About Our Services</h2>
            <p>
              Make It Compound provides financial coaching, educational content, online
              courses, and free resources designed to help middle-income families take
              control of their money and build lasting wealth.
            </p>
            <p>
              <strong>
                We are a financial coaching service, not a licensed financial advisor,
                registered investment advisor, CPA, or attorney.
              </strong>{" "}
              Nothing on this Site, in our courses, or communicated during coaching
              sessions constitutes legal, tax, accounting, or investment advice. All
              content is educational and informational in nature.
            </p>
            <p>
              You are solely responsible for any financial decisions you make. We
              encourage you to consult with a licensed professional before making
              significant financial decisions. See our full Disclaimer for more detail.
            </p>

            {/* 3. Coaching Services */}
            <h2>3. Coaching Services</h2>

            <h3>Booking</h3>
            <p>
              Coaching sessions are booked through Calendly. By booking a session, you
              agree to Calendly&apos;s Terms of Service in addition to these terms. A
              session is confirmed only after you receive a calendar confirmation.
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
            <p>
              <em>
                No-show policy: [Placeholder — define no-show terms before launch, e.g.,
                &ldquo;No-shows without notice forfeit the session fee.&rdquo;]
              </em>
            </p>

            <h3>Results Disclaimer</h3>
            <p>
              Financial results from coaching are not guaranteed. Outcomes depend on
              each client&apos;s effort, circumstances, starting financial position,
              and consistency of implementation. Testimonials shared on this Site
              represent individual experiences and are not a guarantee of similar
              results for any other person.
            </p>

            {/* 4. Online Courses */}
            <h2>4. Online Courses</h2>

            <h3>Platform</h3>
            <p>
              Our online courses are hosted and sold through{" "}
              <a
                href="https://teachable.com"
                target="_blank"
                rel="noopener noreferrer"
              >
                Teachable
              </a>
              . By purchasing a course, you also agree to{" "}
              <a
                href="https://teachable.com/terms-of-use"
                target="_blank"
                rel="noopener noreferrer"
              >
                Teachable&apos;s Terms of Use
              </a>
              .
            </p>

            <h3>Refund Policy</h3>
            <p>
              <em>
                [Placeholder — update before launch. Example: &ldquo;We offer a 14-day
                money-back guarantee on all course purchases. If you are not satisfied,
                contact us within 14 days of purchase for a full refund. No refunds
                are available after 14 days or if more than 50% of the course has been
                completed.&rdquo;]
              </em>
            </p>

            <h3>Personal Use Only</h3>
            <p>
              All course materials — including videos, worksheets, templates, and
              written content — are licensed to you for personal, non-commercial use
              only. You may not share your login credentials, copy, redistribute,
              sublicense, or resell course materials in any form.
            </p>

            {/* 5. Free Resources */}
            <h2>5. Free Resources</h2>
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

            {/* 6. Intellectual Property */}
            <h2>6. Intellectual Property</h2>
            <p>
              All content on this Site — including text, graphics, logos, videos,
              course materials, blog posts, free downloads, and the Make It Compound
              brand — is owned by Make It Compound and protected by applicable
              copyright and intellectual property law.
            </p>
            <p>
              You may not reproduce, distribute, modify, publicly display, or create
              derivative works from any of our content without prior written
              permission. Requests can be sent to{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>
            <p>
              You may share links to our content and quote brief excerpts with
              attribution, provided you do not misrepresent the source or context.
            </p>

            {/* 7. Email List */}
            <h2>7. Email List</h2>
            <p>
              By submitting your email address on this Site — whether through a lead
              magnet form, newsletter signup, or any other form — you agree to receive
              emails from Make It Compound. These may include the resource you
              requested, our weekly newsletter, and occasional promotional emails about
              our courses and coaching services.
            </p>
            <p>
              You can <strong>unsubscribe at any time</strong> by clicking the
              unsubscribe link in any email we send. We will never send you unsolicited
              commercial email beyond what you opted in to receive.
            </p>

            {/* 8. Limitation of Liability */}
            <h2>8. Limitation of Liability</h2>
            <p>
              To the fullest extent permitted by law, Make It Compound and its owner
              shall not be liable for any indirect, incidental, special, consequential,
              or punitive damages arising out of or related to your use of this Site,
              our courses, or our coaching services — including but not limited to
              financial losses resulting from decisions made based on our content or
              guidance.
            </p>
            <p>
              In all cases, our total liability to you shall not exceed the total fees
              you have paid to Make It Compound in the <strong>three months</strong>{" "}
              preceding the claim.
            </p>
            <p>
              You use this Site and our services at your own risk. We make no warranty
              that the Site will be error-free, uninterrupted, or free of harmful
              components.
            </p>

            {/* 9. Governing Law */}
            <h2>9. Governing Law</h2>
            <p>
              <em>
                [Placeholder — specify your state or country before launch. Example:
                &ldquo;These Terms are governed by and construed in accordance with
                the laws of the State of [State], United States, without regard to
                its conflict of law provisions.&rdquo;]
              </em>
            </p>
            <p>
              Any disputes arising from these Terms or your use of the Site shall be
              resolved through good-faith negotiation. If negotiation fails, disputes
              shall be subject to the exclusive jurisdiction of the courts located in
              [jurisdiction].
            </p>

            {/* 10. Changes to These Terms */}
            <h2>10. Changes to These Terms</h2>
            <p>
              We may update these Terms &amp; Conditions at any time. When we do, we
              will revise the &ldquo;Last updated&rdquo; date at the top of this page.
              We will make reasonable efforts to notify you of material changes, but
              your continued use of the Site or our services after any changes are
              posted constitutes your acceptance of the updated Terms.
            </p>
            <p>
              We encourage you to review this page periodically to stay informed of
              any updates.
            </p>

            {/* 11. Contact */}
            <h2>11. Contact Us</h2>
            <p>
              If you have questions about these Terms &amp; Conditions, please contact
              us:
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
