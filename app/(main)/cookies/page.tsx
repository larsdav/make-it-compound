import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/cookies" },
  title: "Cookie Policy",
  description:
    "How Make It Compound uses cookies and similar technologies on its website.",
};

const LAST_UPDATED = "May 27, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";

const cookieRows = [
  {
    name: "_ga",
    provider: "Google Analytics",
    purpose: "Distinguishes unique visitors and tracks usage across sessions",
    duration: "2 years",
  },
  {
    name: "_gid",
    provider: "Google Analytics",
    purpose: "Distinguishes users and tracks session activity",
    duration: "24 hours",
  },
  {
    name: "_ga_*",
    provider: "Google Analytics",
    purpose: "Maintains session state for GA4 measurement ID",
    duration: "2 years",
  },
  {
    name: "__cf_bm",
    provider: "Cloudflare",
    purpose: "Bot detection and management to protect the site",
    duration: "30 minutes",
  },
  {
    name: "__cfruid",
    provider: "Cloudflare",
    purpose: "Affinity session identifier for load-balanced traffic",
    duration: "Session",
  },
  {
    name: "ck_subscriber_id",
    provider: "ConvertKit (Kit)",
    purpose: "Identifies a known newsletter subscriber when an embedded form loads",
    duration: "5 years",
  },
  {
    name: "ck_form_*",
    provider: "ConvertKit (Kit)",
    purpose: "Tracks which embedded form a visitor has interacted with",
    duration: "1 year",
  },
  {
    name: "__Host-launch_darkly",
    provider: "Calendly",
    purpose: "Feature-flag routing for the booking widget",
    duration: "Session",
  },
  {
    name: "_calendly_session",
    provider: "Calendly",
    purpose: "Maintains booking-flow session state",
    duration: "21 days",
  },
];

const browsers = [
  {
    name: "Google Chrome",
    href: "https://support.google.com/chrome/answer/95647",
  },
  {
    name: "Mozilla Firefox",
    href: "https://support.mozilla.org/en-US/kb/clear-cookies-and-site-data-firefox",
  },
  {
    name: "Apple Safari",
    href: "https://support.apple.com/guide/safari/manage-cookies-sfri11471/mac",
  },
  {
    name: "Microsoft Edge",
    href: "https://support.microsoft.com/en-us/microsoft-edge/delete-cookies-in-microsoft-edge-63947406-40ac-c3b8-57b9-2a946a29ae09",
  },
];

export default function Cookies() {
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
          <h1 className="text-3xl font-bold text-brand-black">Cookie Policy</h1>
          <p className="text-slate-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">
          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">

            {/* 1. What Are Cookies */}
            <h2>1. What Are Cookies?</h2>
            <p>
              Cookies are small text files that a website saves to your browser when
              you visit. They are widely used to make websites work properly, remember
              your preferences, and give website owners information about how visitors
              use their site.
            </p>
            <p>
              Cookies are not programs and cannot carry viruses or install software on
              your device. You can control whether cookies are stored through your
              browser settings — see Section 4 for instructions.
            </p>

            {/* 2. How We Use Cookies */}
            <h2>2. How We Use Cookies</h2>

            <h3>Essential Cookies</h3>
            <p>
              Some cookies are necessary for the Site to function correctly. These
              include cookies set by Cloudflare for security and bot detection purposes.
              These cookies do not track you for advertising and cannot be disabled
              without affecting site functionality.
            </p>

            <h3>Analytics Cookies</h3>
            <p>
              We use <strong>Google Analytics</strong> to understand how visitors find
              and use our Site. These cookies collect aggregate, anonymous information
              about page views, time on site, traffic sources, and user journeys. This
              helps us improve our content and user experience.
            </p>
            <p>
              Google Analytics data is processed by Google LLC. You can opt out of
              Google Analytics tracking by installing the{" "}
              <a
                href="https://tools.google.com/dlpage/gaoptout"
                target="_blank"
                rel="noopener noreferrer"
              >
                Google Analytics Opt-out Browser Add-on
              </a>
              .
            </p>

            <h3>Third-party cookies</h3>
            <p>
              When you interact with embedded tools on our Site — such as the Calendly
              booking widget, ConvertKit email forms, or Teachable course pages — those
              services may set their own cookies on your device. These cookies are
              governed by the respective provider&apos;s privacy and cookie policies,
              not ours. See Section 3 for a full list of known cookies.
            </p>

            {/* 3. Cookie Table */}
            <h2>3. Cookies We Use</h2>
            <p>
              The table below lists the cookies currently in use on{" "}
              <a href="https://makeitcompound.com">makeitcompound.com</a>. Third-party
              providers may update their cookie names from time to time; the
              authoritative reference is each provider&apos;s own privacy policy
              linked from <Link href="/privacy">our Privacy Policy</Link>.
            </p>

          </div>

          {/* Cookie table — outside prose to control overflow */}
          <div className="mt-6 mb-8 overflow-x-auto rounded-xl border border-stone-200">
            <table className="w-full text-sm text-left">
              <thead className="bg-brand-green-light text-brand-black">
                <tr>
                  {["Cookie Name", "Provider", "Purpose", "Duration"].map((h) => (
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
                {cookieRows.map(({ name, provider, purpose, duration }) => (
                  <tr key={name} className="bg-white">
                    <td className="px-4 py-3 font-mono text-xs text-brand-black whitespace-nowrap">
                      {name}
                    </td>
                    <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                      {provider}
                    </td>
                    <td className="px-4 py-3 text-slate-600 min-w-[200px]">
                      {purpose}
                    </td>
                    <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                      {duration}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">

            {/* 4. Managing Cookies */}
            <h2>4. Managing Cookies</h2>
            <p>
              You can control and delete cookies through your browser settings. Most
              browsers allow you to:
            </p>
            <ul>
              <li>View which cookies are stored on your device</li>
              <li>Delete some or all cookies</li>
              <li>Block cookies from specific sites or all sites</li>
              <li>Be notified before a cookie is stored</li>
            </ul>
            <p>Instructions for the most common browsers:</p>
            <ul>
              {browsers.map(({ name, href }) => (
                <li key={name}>
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {name}
                  </a>
                </li>
              ))}
            </ul>
            <p>
              <strong>Please note:</strong> disabling cookies — particularly essential
              cookies — may affect the functionality of certain parts of this Site,
              including the booking widget and email signup forms.
            </p>

            {/* 5. Cloudflare Web Analytics Note */}
            <h2>5. Cloudflare Web Analytics</h2>
            <p>
              In addition to Google Analytics, we use{" "}
              <strong>Cloudflare Web Analytics</strong> to measure site traffic and
              performance. Cloudflare Web Analytics is designed with privacy in mind:
            </p>
            <ul>
              <li>It does not use cookies</li>
              <li>It does not track individuals across sites</li>
              <li>It does not fingerprint or profile visitors</li>
              <li>Data is aggregated and anonymous</li>
            </ul>
            <p>
              Because Cloudflare Web Analytics sets no cookies, it is not listed in
              the cookie table above. You can read more in{" "}
              <a
                href="https://www.cloudflare.com/web-analytics/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Cloudflare&apos;s Web Analytics documentation
              </a>
              .
            </p>

            {/* 6. EU/UK note */}
            <h2>6. Visitors from the EU, UK, and Switzerland</h2>
            <p>
              Make It Compound is operated from the United States and our
              marketing site is primarily intended for U.S. visitors. If you
              access the Site from the EU, UK, Switzerland, or another
              jurisdiction that requires prior consent for non-essential
              cookies (for example, ePrivacy Directive countries), the
              analytics and embedded-vendor cookies described in the table
              above are <strong>not</strong> set until you choose to interact
              with the corresponding tool (e.g., load the Calendly widget,
              submit a ConvertKit form). You may control or block any cookie
              using the browser instructions in Section 4. If you have a
              specific request to confirm or remove cookies set by your visit,
              email{" "}
              <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
            </p>

            {/* 7. Changes */}
            <h2>7. Changes to This Policy</h2>
            <p>
              We may update this Cookie Policy from time to time as our use of cookies
              or applicable regulations change. When we do, we will revise the
              &ldquo;Last updated&rdquo; date at the top of this page. We encourage
              you to review this page periodically to stay informed.
            </p>

            {/* 8. Contact */}
            <h2>8. Contact Us</h2>
            <p>
              If you have questions about our use of cookies, please contact us:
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
            <Link href="/terms" className="hover:text-brand-green transition-colors">
              Terms
            </Link>
            <Link href="/contact" className="hover:text-brand-green transition-colors">
              Contact
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
