import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  alternates: { canonical: "/disclaimer" },
  title: "Disclaimer",
  description:
    "Important disclaimers regarding the financial education and coaching content provided by Make It Compound.",
};

const LAST_UPDATED = "May 13, 2026";
const CONTACT_EMAIL = "hello@makeitcompound.com";

export default function Disclaimer() {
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
          <h1 className="text-3xl font-bold text-brand-black">Disclaimer</h1>
          <p className="text-slate-500 text-sm mt-2">Last updated: {LAST_UPDATED}</p>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-16">
        <div className="bg-white rounded-2xl shadow-sm p-8 lg:p-12">

          {/* ── Gold accent box — key legal statement ── */}
          <div className="border-l-4 border-brand-gold bg-brand-gold/5 rounded-r-2xl px-6 py-5 mb-10">
            <p className="text-brand-black font-semibold text-base leading-relaxed">
              Make It Compound provides financial education and coaching for
              informational purposes only. Nothing on this website, in our courses,
              emails, or coaching sessions constitutes personalized investment advice,
              tax advice, or legal advice.{" "}
              <strong>
                Always consult a licensed financial advisor, CPA, or attorney before
                making significant financial decisions.
              </strong>
            </p>
          </div>

          <div className="prose prose-slate max-w-none prose-headings:font-bold prose-headings:text-brand-black prose-a:text-brand-green prose-a:no-underline hover:prose-a:underline prose-strong:text-brand-black">

            {/* 1. Not Financial Advice */}
            <h2>1. Not Financial Advice</h2>
            <p>
              Make It Compound is a financial coaching and education service. We are
              not a registered investment advisor, broker-dealer, licensed financial
              planner, CPA, or attorney. We do not hold any securities licenses.
            </p>
            <p>
              All content published on this website — including blog posts, free
              downloads, course materials, email newsletters, social media posts, and
              information shared during coaching sessions — is provided for{" "}
              <strong>educational and informational purposes only</strong>. It is
              general in nature and does not take into account your individual financial
              situation, goals, risk tolerance, tax circumstances, or legal needs.
            </p>
            <p>
              Nothing on this site constitutes:
            </p>
            <ul>
              <li>Personalized investment advice or recommendations</li>
              <li>Tax advice or tax preparation services</li>
              <li>Legal advice of any kind</li>
              <li>An offer to buy or sell any financial product or security</li>
            </ul>
            <p>
              Before making any financial decision — including but not limited to
              opening investment accounts, changing your debt payoff strategy, altering
              your tax approach, or modifying retirement contributions — please consult
              with a licensed and qualified professional who can advise you based on
              your specific circumstances.
            </p>

            {/* 2. No Guarantees */}
            <h2>2. No Guarantees of Results</h2>
            <p>
              Financial outcomes vary significantly based on individual circumstances,
              income, existing debt, market conditions, personal effort, and
              consistency of implementation. We make no representations or guarantees
              that you will achieve any specific financial result from using our
              website, following our content, enrolling in our courses, or participating
              in coaching.
            </p>
            <p>
              Testimonials and client stories shared on this site represent the
              individual experiences of specific clients and are not typical results.
              They are provided for illustrative purposes only. Your results may differ
              materially.
            </p>
            <p>
              Coaching and education can be powerful tools — but they are not a
              substitute for disciplined action, good judgment, and professional
              advice where appropriate.
            </p>

            {/* 3. Third-Party Links */}
            <h2>3. Third-Party Links &amp; Services</h2>
            <p>
              This website may contain links to third-party websites and services,
              including but not limited to Teachable, Calendly, ConvertKit, and
              YouTube. These links are provided for your convenience and do not
              constitute an endorsement of the content, products, or practices of
              those sites.
            </p>
            <p>
              We have no control over and accept no responsibility for the content,
              privacy practices, terms of service, or accuracy of any third-party
              website. When you leave our site, we encourage you to review the
              applicable terms and privacy policy of any third-party site you visit.
            </p>

            {/* 4. Accuracy of Information */}
            <h2>4. Accuracy of Information</h2>
            <p>
              We make every reasonable effort to ensure that the information published
              on this site is accurate, complete, and up to date at the time of
              publication. However, financial laws, tax regulations, contribution
              limits, and market conditions change frequently. Information that was
              accurate when published may become outdated.
            </p>
            <p>
              We recommend verifying any specific financial figures, tax rules, or
              regulatory requirements with a qualified professional or directly with
              the relevant government agency before acting on them.
            </p>
            <p>
              Make It Compound is not liable for any errors, omissions, or outdated
              information on this site, or for any losses or damages arising from
              reliance on such information.
            </p>

            {/* 5. Affiliate Disclosure */}
            <h2>5. Affiliate Disclosure</h2>
            <p>
              Some links on this website may be affiliate links. This means that if
              you click a link and make a purchase, we may earn a commission — at no
              additional cost to you. This helps support the free content and resources
              we provide.
            </p>
            <p>
              We only recommend products, tools, and services that we genuinely believe
              provide value and that are consistent with our mission to help families
              build financial confidence. Our editorial opinions are not influenced by
              affiliate relationships.
            </p>
            <p>
              <em>
                [Placeholder — list specific affiliate programs or partners here before
                launch. Examples: Amazon Associates, specific financial tools, etc.]
              </em>
            </p>

            {/* 6. Contact */}
            <h2>6. Contact Us</h2>
            <p>
              If you have questions about this Disclaimer or about the nature of our
              services, please reach out:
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
            <Link href="/cookies" className="hover:text-brand-green transition-colors">
              Cookies
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
