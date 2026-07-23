import Link from "next/link";
import Image from "next/image";
import { NAV_LINKS, FOOTER_RESOURCE_LINKS, SOCIAL_LINKS } from "@/lib/constants";
import FooterTagline from "@/components/layout/FooterTagline";
import NewsletterSignup from "@/components/marketing/NewsletterSignup";

const YouTubeIcon = () => (
  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
    <path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
  </svg>
);

const InstagramIcon = () => (
  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
    <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" />
  </svg>
);

const LinkedInIcon = () => (
  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
    <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
  </svg>
);

const FacebookIcon = () => (
  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
    <path d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047V9.413c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073z" />
  </svg>
);

const socialItems = [
  { key: "youtube" as const, Icon: YouTubeIcon, label: "YouTube" },
  { key: "instagram" as const, Icon: InstagramIcon, label: "Instagram" },
  { key: "facebook" as const, Icon: FacebookIcon, label: "Facebook Group" },
  { key: "linkedin" as const, Icon: LinkedInIcon, label: "LinkedIn" },
];

export default function Footer() {
  return (
    <footer className="bg-dark-800 border-t border-mint/15">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        {/* Newsletter capture */}
        <div className="mb-12 pb-12 border-b border-mint/15 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="max-w-md">
            <h3 className="text-xs font-bold text-paper uppercase tracking-widest mb-2">
              Stay in the loop
            </h3>
            <p className="text-sm text-paper/60 leading-relaxed">
              Practical money + coaching tips, plus the occasional product
              update. No spam — unsubscribe anytime.
            </p>
          </div>
          <NewsletterSignup
            variant="footer"
            source="footer"
            className="w-full lg:max-w-sm"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-10">
          {/* Brand */}
          <div>
            <div className="mb-3">
              <Image
                src="/logo-horizontal-reversed.svg"
                alt="Make It Compound"
                width={636}
                height={162}
                unoptimized
                className="h-8 w-auto"
              />
            </div>
            <FooterTagline />
            <p className="text-sm text-paper/60 leading-relaxed">
              The budgeting app built for financial coaches and the clients
              they work with.
            </p>
          </div>

          {/* Quick links */}
          <div>
            <h3 className="text-xs font-bold text-paper uppercase tracking-widest mb-4">
              Navigate
            </h3>
            <ul className="space-y-2.5">
              {[
                { label: "Home", href: "/" },
                ...NAV_LINKS,
                { label: "Budgeting Methods", href: "/budgeting-methods" },
                { label: "Newsletter", href: "/newsletter" },
              ].map(
                ({ label, href }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      className="text-sm text-paper/60 hover:text-mint transition-colors"
                    >
                      {label}
                    </Link>
                  </li>
                )
              )}
            </ul>
          </div>

          {/* Resources */}
          <div>
            <h3 className="text-xs font-bold text-paper uppercase tracking-widest mb-4">
              Free Resources
            </h3>
            <ul className="space-y-2.5">
              {FOOTER_RESOURCE_LINKS.map(({ label, href }, i) => {
                const isFile = href.endsWith(".pdf") || href.endsWith(".xlsx");
                return (
                  <li key={label}>
                    {isFile ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`text-sm transition-colors ${
                          i === 0
                            ? "text-gold-light font-semibold hover:text-gold"
                            : "text-paper/60 hover:text-mint"
                        }`}
                      >
                        {label}
                      </a>
                    ) : (
                      <Link
                        href={href}
                        className={`text-sm transition-colors ${
                          i === 0
                            ? "text-gold-light font-semibold hover:text-gold"
                            : "text-paper/60 hover:text-mint"
                        }`}
                      >
                        {label}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Social + CTA */}
          <div>
            <h3 className="text-xs font-bold text-paper uppercase tracking-widest mb-4">
              Connect
            </h3>
            <div className="flex gap-4 mb-6">
              {socialItems
                .filter(({ key }) => Boolean(SOCIAL_LINKS[key]))
                .map(({ key, Icon, label }) => (
                  <a
                    key={key}
                    href={SOCIAL_LINKS[key]}
                    aria-label={`Follow on ${label}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-paper/60 hover:text-mint transition-colors"
                  >
                    <Icon />
                  </a>
                ))}
            </div>
            <p className="text-sm text-paper/60 mb-3">
              Coach a book of clients? Apply to join.
            </p>
            <Link
              href="/coaches/apply"
              className="inline-block bg-brand-gold text-brand-black text-sm font-semibold px-5 py-2.5 rounded-2xl hover:bg-gold-light transition-colors"
            >
              Apply as a Coach →
            </Link>
          </div>
        </div>

        <div className="border-t border-mint/15 mt-12 pt-6 flex flex-col sm:flex-row justify-between items-center gap-3 text-xs text-paper/60">
          <p>© {new Date().getFullYear()} Make It Compound. All rights reserved.</p>
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <Link href="/help" className="hover:text-mint transition-colors">
              Help
            </Link>
            <Link href="/contact" className="hover:text-mint transition-colors">
              Contact
            </Link>
            <Link href="/privacy" className="hover:text-mint transition-colors">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-mint transition-colors">
              Terms &amp; Conditions
            </Link>
            <Link href="/cookies" className="hover:text-mint transition-colors">
              Cookie Policy
            </Link>
            <Link href="/disclaimer" className="hover:text-mint transition-colors">
              Disclaimer
            </Link>
            <Link href="/security" className="hover:text-mint transition-colors">
              Security
            </Link>
            <Link href="/dpa" className="hover:text-mint transition-colors">
              DPA
            </Link>
            <Link href="/subprocessors" className="hover:text-mint transition-colors">
              Sub-processors
            </Link>
            <a
              href="https://status.makeitcompound.com"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-mint transition-colors"
            >
              System Status
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
