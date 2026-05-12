import Link from "next/link";

const footerLinks = [
  { label: "Home", href: "/" },
  { label: "About", href: "/about" },
  { label: "Blog", href: "/blog" },
  { label: "Resources", href: "/resources" },
  { label: "Courses", href: "/courses" },
  { label: "Work With Me", href: "/work-with-me" },
  { label: "Book a Call", href: "/book" },
];

export default function Footer() {
  return (
    <footer className="bg-slate-900 text-slate-400">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
          <div>
            <div className="text-xl font-bold text-white mb-3">
              Make It <span className="text-emerald-400">Compound</span>
            </div>
            <p className="text-sm leading-relaxed max-w-xs">
              Empowering middle-income families to take control of their
              finances — building the knowledge, habits, and confidence to turn
              everyday dollars into lasting wealth.
            </p>
          </div>

          <div>
            <h3 className="text-white font-semibold mb-4 text-sm uppercase tracking-wider">
              Navigate
            </h3>
            <ul className="space-y-2">
              {footerLinks.map(({ label, href }) => (
                <li key={href}>
                  <Link
                    href={href}
                    className="text-sm hover:text-emerald-400 transition-colors"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="text-white font-semibold mb-4 text-sm uppercase tracking-wider">
              Connect
            </h3>
            <ul className="space-y-2 text-sm mb-6">
              <li>
                <a href="#" className="hover:text-emerald-400 transition-colors">
                  YouTube Channel
                </a>
              </li>
              <li>
                <a href="#" className="hover:text-emerald-400 transition-colors">
                  Newsletter
                </a>
              </li>
              <li>
                <a href="#" className="hover:text-emerald-400 transition-colors">
                  Instagram
                </a>
              </li>
              <li>
                <a href="#" className="hover:text-emerald-400 transition-colors">
                  LinkedIn
                </a>
              </li>
            </ul>
            <p className="text-sm mb-3">
              Get weekly money tips straight to your inbox.
            </p>
            <Link
              href="/book"
              className="inline-block bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-emerald-700 transition-colors"
            >
              Book a Free Call
            </Link>
          </div>
        </div>

        <div className="border-t border-slate-800 mt-10 pt-6 flex flex-col sm:flex-row justify-between items-center gap-2 text-sm text-slate-500">
          <p>© 2026 Make It Compound. All rights reserved.</p>
          <p>Built for families ready to build real wealth.</p>
        </div>
      </div>
    </footer>
  );
}
