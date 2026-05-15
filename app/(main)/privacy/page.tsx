import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/privacy" },
  title: "Privacy Policy",
  description:
    "How Make It Compound collects, uses, and protects your personal information.",
};

const LAST_UPDATED = "May 13, 2026";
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
              <a href="https://makeitcompound.com">makeitcompound.com</a> or interact
              with our services.
            </p>
            <p>
              If you have questions about this policy, you can reach us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            {/* 2. Information We Collect */}
            <h2>2. Information We Collect</h2>

            <h3>Information you give us</h3>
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
            </p>

            <h3>Cookies</h3>
            <p>
              We use a small number of cookies to make the site work properly and to
              understand how visitors use it. Google Analytics sets cookies to
              distinguish users and track sessions. You can control cookies through
              your browser settings. Disabling cookies may affect some site
              functionality. For a full list of cookies we use, see our{" "}
              <Link href="/cookies">Cookie Policy</Link>.
            </p>

            {/* 3. How We Use Your Information */}
            <h2>3. How We Use Your Information</h2>
            <p>We use the information we collect to:</p>
            <ul>
              <li>Deliver the Family Budget Starter Kit and other free resources you requested</li>
              <li>Send our email newsletter with financial tips and updates (ConvertKit)</li>
              <li>Respond to your questions and inquiries</li>
              <li>Improve our website and content based on how visitors use the site</li>
              <li>Operate and maintain our services</li>
            </ul>
            <p>
              <strong>We never sell your personal data to third parties.</strong> We
              do not share your information with advertisers or data brokers.
            </p>

            {/* 4. Email Marketing */}
            <h2>4. Email Marketing</h2>
            <p>
              Our email newsletter is powered by{" "}
              <strong>ConvertKit</strong> (Kit). When you subscribe, your name and
              email address are stored in ConvertKit&apos;s system and governed by
              their privacy policy.
            </p>
            <p>
              You can <strong>unsubscribe at any time</strong> by clicking the
              unsubscribe link at the bottom of any email we send. We will never send
              you emails you did not opt in to receive.
            </p>
            <p>
              For more information on how ConvertKit handles your data, see the{" "}
              <a
                href="https://kit.com/privacy"
                target="_blank"
                rel="noopener noreferrer"
              >
                ConvertKit Privacy Policy
              </a>
              .
            </p>

            {/* 5. Third-Party Services */}
            <h2>5. Third-Party Services</h2>
            <p>
              We use the following third-party services to operate Make It Compound.
              Each service collects and processes data according to its own privacy
              policy.
            </p>
            <ul>
              <li>
                <strong>Google Analytics</strong> — Site analytics and traffic
                measurement.{" "}
                <a
                  href="https://policies.google.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Google Privacy Policy
                </a>
              </li>
              <li>
                <strong>Cloudflare</strong> — Website hosting and privacy-friendly
                analytics.{" "}
                <a
                  href="https://www.cloudflare.com/privacypolicy/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Cloudflare Privacy Policy
                </a>
              </li>
              <li>
                <strong>ConvertKit (Kit)</strong> — Email marketing and list
                management.{" "}
                <a
                  href="https://kit.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  ConvertKit Privacy Policy
                </a>
              </li>
              <li>
                <strong>Calendly</strong> — Appointment booking for coaching calls.{" "}
                <a
                  href="https://calendly.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Calendly Privacy Policy
                </a>
              </li>
              <li>
                <strong>Teachable</strong> — Online course hosting and delivery.{" "}
                <a
                  href="https://teachable.com/privacy-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Teachable Privacy Policy
                </a>
              </li>
            </ul>
            <p>
              We are not responsible for the privacy practices of these third-party
              services. We encourage you to review their policies directly.
            </p>

            {/* 6. Data Retention */}
            <h2>6. Data Retention</h2>
            <p>
              We retain your personal information for as long as necessary to provide
              our services or as required by law.
            </p>
            <ul>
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

            {/* 7. Your Rights */}
            <h2>7. Your Rights</h2>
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
              To make any of these requests, email us at{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. We will
              respond within a reasonable timeframe.
            </p>

            {/* 8. Children's Privacy */}
            <h2>8. Children&apos;s Privacy</h2>
            <p>
              Make It Compound is not directed at children under the age of 13. We do
              not knowingly collect personal information from children. If you believe
              a child under 13 has provided us with personal information, please
              contact us immediately and we will take steps to delete that information.
            </p>

            {/* 9. Changes to This Policy */}
            <h2>9. Changes to This Policy</h2>
            <p>
              We may update this Privacy Policy from time to time to reflect changes
              in our practices or applicable law. When we do, we will revise the
              &ldquo;Last updated&rdquo; date at the top of this page. We encourage
              you to review this page periodically. Continued use of the site after
              any changes constitutes your acceptance of the updated policy.
            </p>

            {/* 10. Contact */}
            <h2>10. Contact Us</h2>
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
            <Link href="/contact" className="hover:text-brand-green transition-colors">
              Contact
            </Link>
            <Link href="/blog" className="hover:text-brand-green transition-colors">
              Blog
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
