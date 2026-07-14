"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import ThemeToggle from "@/components/portal/ThemeToggle";

// Per the SaaS-pivot spec, the admin has a distinct primary navigation:
//   • Platform   — /admin overview (metrics + recent signups)
//   • My Clients — /admin/clients (customers connected via admin's coach code)
//   • Coaches    — /admin/coaches (all coaches on the platform)
//   • App        — /app (admin's own personal budget, if any)
//
// "App" is included so the admin can quickly jump to their own customer view
// without leaving the admin section nav context.
const NAV = [
  { label: "Platform",   href: "/admin" },
  { label: "My Clients", href: "/admin/clients" },
  { label: "Coaches",    href: "/admin/coaches" },
];

// Secondary admin pages — accessible from the platform overview's quick
// links, kept in the sidebar so the admin can reach them while reviewing.
const SECONDARY_NAV = [
  { label: "All Users",        href: "/admin/users" },
  { label: "Subscriptions",    href: "/admin/subscriptions" },
  { label: "Invites",          href: "/admin/invites" },
  { label: "Audit Log",        href: "/admin/audit" },
  { label: "Orphaned Items",   href: "/admin/orphaned-items" },
  { label: "Search Analytics", href: "/admin/search-analytics" },
];

interface NavContentProps {
  pathname: string;
  userEmail: string;
  onNavigate?: () => void;
  onSignOut: () => void;
}

function NavContent({ pathname, userEmail, onNavigate, onSignOut }: NavContentProps) {
  return (
    <>
      <nav className="flex-1 px-3 py-4 space-y-1">
        {NAV.map(({ label, href }) => {
          const active = pathname === href || (href !== "/admin" && pathname.startsWith(`${href}/`));
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              className={`block px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                active
                  ? "bg-white/10 text-brand-gold"
                  : "text-white/70 hover:bg-white/5 hover:text-white"
              }`}
            >
              {label}
            </Link>
          );
        })}

        <div className="pt-3 mt-3 border-t border-white/10 space-y-0.5">
          <p className="px-3 pb-1 text-[10px] font-bold text-white/40 uppercase tracking-widest">More</p>
          {SECONDARY_NAV.map(({ label, href }) => {
            const active = pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                onClick={onNavigate}
                className={`block px-3 py-2 rounded-xl text-xs font-medium transition-colors ${
                  active
                    ? "bg-white/10 text-brand-gold"
                    : "text-white/60 hover:bg-white/5 hover:text-white"
                }`}
              >
                {label}
              </Link>
            );
          })}
        </div>

        <div className="pt-4 mt-4 border-t border-white/10">
          <Link
            href="/app"
            onClick={onNavigate}
            className="block px-3 py-2.5 rounded-xl text-sm font-medium text-white/70 hover:bg-white/5 hover:text-white transition-colors"
          >
            App (my budget) →
          </Link>
        </div>
      </nav>

      <div className="border-t border-white/10 p-4">
        <p className="text-xs text-white/40 truncate mb-2">{userEmail}</p>
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onSignOut}
            className="text-sm text-white/60 hover:text-white transition-colors"
          >
            Sign Out
          </button>
          <ThemeToggle />
        </div>
      </div>
    </>
  );
}

export default function AdminSidebar({ userEmail }: { userEmail: string }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  async function signOut() {
    // Tell other tabs to bail BEFORE we hit the server so they unmount
    // sensitive UI right away rather than after their next navigation.
    try {
      const bc = new BroadcastChannel("mic-auth");
      bc.postMessage({ type: "logout" });
      bc.close();
    } catch { /* noop */ }
    await fetch("/api/auth/sign-out", { method: "POST" });
    window.location.href = "/auth/sign-in";
  }

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-brand-black text-white min-h-screen">
        <div className="px-6 py-5 border-b border-white/10">
          <Link href="/">
            <Image
              src="/logo-horizontal-reversed.svg"
              alt="Make It Compound"
              width={636}
              height={162}
              unoptimized
              className="h-7 w-auto"
            />
          </Link>
          <p className="text-xs text-brand-gold mt-1 uppercase tracking-widest">Admin</p>
        </div>
        <NavContent pathname={pathname} userEmail={userEmail} onSignOut={signOut} />
      </aside>

      {/* Mobile top bar */}
      <div className="lg:hidden fixed top-0 left-0 right-0 z-40 bg-brand-black text-white h-14 flex items-center px-4 gap-3">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          className="p-1.5 rounded-lg text-white/60 hover:text-white transition-colors"
          aria-label="Open menu"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <Link href="/">
          <Image
            src="/logo-horizontal-reversed.svg"
            alt="Make It Compound"
            width={636}
            height={162}
            unoptimized
            className="h-6 w-auto"
          />
        </Link>
        <span className="text-xs text-brand-gold uppercase tracking-widest ml-1">Admin</span>
      </div>

      {/* Backdrop */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Mobile drawer */}
      <div
        className={`lg:hidden fixed inset-y-0 left-0 z-50 w-72 bg-brand-black text-white flex flex-col transform transition-transform duration-300 ease-in-out ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
          <div>
            <Link href="/" onClick={() => setMobileOpen(false)}>
              <Image
                src="/logo-horizontal-reversed.svg"
                alt="Make It Compound"
                width={636}
                height={162}
                unoptimized
                className="h-6 w-auto"
              />
            </Link>
            <p className="text-xs text-brand-gold mt-0.5 uppercase tracking-widest">Admin</p>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="p-1.5 rounded-lg text-white/40 hover:text-white transition-colors"
            aria-label="Close menu"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <NavContent pathname={pathname} userEmail={userEmail} onNavigate={() => setMobileOpen(false)} onSignOut={signOut} />
      </div>
    </>
  );
}
