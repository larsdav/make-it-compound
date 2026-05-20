"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import ThemeToggle from "@/components/portal/ThemeToggle";
import UserAvatar from "@/components/app/UserAvatar";

const NAV = [
  { label: "Dashboard",    href: "/app",              icon: HomeIcon },
  { label: "Accounts",     href: "/app/accounts",     icon: BankIcon },
  { label: "Transactions", href: "/app/transactions", icon: ListIcon },
  { label: "Budget",       href: "/app/budget",       icon: BudgetIcon },
  { label: "Goals & Debts",href: "/app/goals",        icon: GoalIcon },
  { label: "Reports",      href: "/app/reports",      icon: ReportIcon },
  { label: "Find a coach", href: "/app/find-a-coach", icon: CoachIcon },
  { label: "Analytics",    href: "/app/analytics",    icon: ChartIcon },
  { label: "Subscriptions",href: "/app/subscriptions",icon: RepeatIcon },
  { label: "Forecast",     href: "/app/forecast",     icon: ForecastIcon },
  { label: "Bills",        href: "/app/bills",        icon: BillIcon },
  { label: "Tax Summary",  href: "/app/taxes",        icon: TaxIcon },
  { label: "Interest paid", href: "/app/interest",    icon: InterestIcon },
  { label: "Settings",     href: "/app/settings",     icon: GearIcon },
];

interface NavLinksProps {
  pathname: string;
  isAdmin: boolean;
  isCoach: boolean;
  userEmail: string;
  userFullName: string | null;
  avatarKey: string | null;
  onNavigate?: () => void;
  onSignOut: () => void;
}

function NavLinks({ pathname, isAdmin, isCoach, userEmail, userFullName, avatarKey, onNavigate, onSignOut }: NavLinksProps) {
  return (
    <>
      <nav aria-label="Portal navigation" className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        {NAV.map(({ label, href, icon: Icon }) => {
          const active = pathname === href || (href !== "/app" && pathname.startsWith(href));
          return (
            <Link
              key={href}
              href={href}
              prefetch={false}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors group ${
                active
                  ? "bg-brand-green text-white"
                  : "text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 hover:text-brand-black dark:hover:text-white"
              }`}
            >
              <span aria-hidden="true" className={active ? "text-white" : "text-slate-400 dark:text-slate-500 group-hover:text-brand-green transition-colors"}>
                <Icon />
              </span>
              {label}
            </Link>
          );
        })}

        {(isCoach || isAdmin) && (
          <div className="pt-4 mt-3 border-t border-stone-100 dark:border-gray-800 space-y-0.5">
            <p className="px-3 pb-1 text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest">
              {isAdmin ? "Admin" : "Coach"}
            </p>
            <Link
              href="/coach"
              prefetch={false}
              onClick={onNavigate}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors group ${
                pathname.startsWith("/coach")
                  ? "bg-brand-gold/10 text-brand-gold"
                  : "text-slate-600 dark:text-slate-300 hover:bg-amber-50 dark:hover:bg-gray-800 hover:text-brand-gold"
              }`}
            >
              <span className="text-brand-gold"><ShieldIcon /></span>
              Coach view
            </Link>
            {isAdmin && (
              <Link
                href="/admin"
                prefetch={false}
                onClick={onNavigate}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors group ${
                  pathname.startsWith("/admin")
                    ? "bg-brand-gold/10 text-brand-gold"
                    : "text-slate-600 dark:text-slate-300 hover:bg-amber-50 dark:hover:bg-gray-800 hover:text-brand-gold"
                }`}
              >
                <span className="text-brand-gold"><ShieldIcon /></span>
                Admin Dashboard
              </Link>
            )}
          </div>
        )}
      </nav>

      <div className="border-t border-stone-100 dark:border-gray-800 px-4 py-4">
        <div className="flex items-center gap-3 mb-3">
          <UserAvatar avatarKey={avatarKey} email={userEmail} name={userFullName} size={32} />
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate min-w-0">{userEmail}</p>
        </div>
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onSignOut}
            className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500 hover:text-rose-500 transition-colors"
          >
            <SignOutIcon />
            Sign out
          </button>
          <ThemeToggle />
        </div>
      </div>
    </>
  );
}

export default function PortalSidebar({
  isAdmin,
  isCoach = false,
  userEmail,
  userFullName = null,
  avatarKey = null,
}: {
  isAdmin: boolean;
  isCoach?: boolean;
  userEmail: string;
  userFullName?: string | null;
  avatarKey?: string | null;
}) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mobileOpen) return;
    const firstFocusable = drawerRef.current?.querySelector<HTMLElement>("a[href], button:not([disabled])");
    firstFocusable?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") { setMobileOpen(false); moreButtonRef.current?.focus(); }
      if (e.key !== "Tab" || !drawerRef.current) return;
      const focusable = Array.from(drawerRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"));
      if (focusable.length === 0) return;
      const first = focusable[0]!, last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  async function signOut() {
    await fetch("/api/auth/sign-out", { method: "POST" });
    window.location.href = "/auth/sign-in";
  }

  return (
    <>
      {/* Mobile bottom nav */}
      <nav aria-label="Mobile navigation" className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-gray-900 border-t border-stone-200 dark:border-gray-700 flex items-stretch h-16 safe-area-bottom">
        {([
          { label: "Home",   href: "/app",              icon: HomeIcon },
          { label: "Txns",   href: "/app/transactions", icon: ListIcon },
          { label: "Budget", href: "/app/budget",       icon: BudgetIcon },
          { label: "Goals",  href: "/app/goals",        icon: GoalIcon },
        ] as { label: string; href: string; icon: () => React.ReactElement }[]).map(({ label, href, icon: Icon }) => {
          const active = pathname === href || (href !== "/app" && pathname.startsWith(href));
          return (
            <Link
              key={label}
              href={href}
              prefetch={false}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
                active ? "text-brand-green" : "text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300"
              }`}
              aria-current={active ? "page" : undefined}
            >
              <span className={active ? "text-brand-green" : ""} aria-hidden="true"><Icon /></span>
              {label}
            </Link>
          );
        })}
        <button
          ref={moreButtonRef}
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={mobileOpen}
          className="flex-1 flex flex-col items-center justify-center gap-0.5 text-xs font-medium text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 transition-colors"
        >
          <span aria-hidden="true"><HamburgerIcon /></span>
          More
        </button>
      </nav>

      {/* Desktop sidebar */}
      <aside aria-label="Main navigation" className="hidden lg:flex flex-col w-60 shrink-0 bg-white dark:bg-gray-900 border-r border-stone-200 dark:border-gray-700 min-h-screen sticky top-0 h-screen overflow-y-auto">
        <div className="px-5 py-5 border-b border-stone-100 dark:border-gray-800">
          <Link href="/" className="block">
            <span className="text-base font-bold text-brand-black dark:text-white tracking-tight">
              Make It <span className="text-brand-green">Compound</span>
            </span>
            <span className="block text-xs text-slate-400 dark:text-slate-500 mt-0.5">Client Portal</span>
          </Link>
        </div>
        <NavLinks pathname={pathname} isAdmin={isAdmin} isCoach={isCoach} userEmail={userEmail} userFullName={userFullName} avatarKey={avatarKey} onSignOut={signOut} />
      </aside>

      {/* Mobile top bar */}
      <div className="lg:hidden fixed top-0 left-0 right-0 z-40 bg-white dark:bg-gray-900 border-b border-stone-200 dark:border-gray-700 h-14 flex items-center px-4 gap-3">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
          aria-label="Open menu"
        >
          <HamburgerIcon />
        </button>
        <Link href="/" className="block">
          <span className="text-sm font-bold text-brand-black dark:text-white tracking-tight">
            Make It <span className="text-brand-green">Compound</span>
          </span>
        </Link>
        <div className="ml-auto">
          <ThemeToggle />
        </div>
      </div>

      {/* Mobile drawer backdrop */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Mobile drawer */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation menu"
        className={`lg:hidden fixed inset-y-0 left-0 z-50 w-72 bg-white dark:bg-gray-900 flex flex-col transform transition-transform duration-300 ease-in-out ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        aria-hidden={!mobileOpen}
      >
        <div className="px-5 py-4 border-b border-stone-100 dark:border-gray-800 flex items-center justify-between shrink-0">
          <Link href="/" onClick={() => setMobileOpen(false)}>
            <span className="text-base font-bold text-brand-black dark:text-white tracking-tight">
              Make It <span className="text-brand-green">Compound</span>
            </span>
            <span className="block text-xs text-slate-400 dark:text-slate-500 mt-0.5">Client Portal</span>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="p-2 rounded-lg text-slate-400 dark:text-slate-500 hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
            aria-label="Close menu"
          >
            <XIcon />
          </button>
        </div>
        <NavLinks pathname={pathname} isAdmin={isAdmin} isCoach={isCoach} userEmail={userEmail} userFullName={userFullName} avatarKey={avatarKey} onNavigate={() => setMobileOpen(false)} onSignOut={signOut} />
      </div>
    </>
  );
}

function HamburgerIcon() {
  return (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}
function XIcon() {
  return (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}
function HomeIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7m-9 2v8a2 2 0 002 2h2a2 2 0 002-2v-4a2 2 0 012-2h2a2 2 0 012 2v4a2 2 0 002 2h2a2 2 0 002-2v-8M5 10v10" />
    </svg>
  );
}
function BankIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M3 10l9-7 9 7" />
    </svg>
  );
}
function ListIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
    </svg>
  );
}
function BudgetIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
    </svg>
  );
}
function GoalIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
    </svg>
  );
}
function ChartIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 3.055A9.001 9.001 0 1020.945 13H11V3.055z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20.488 9H15V3.512A9.025 9.025 0 0120.488 9z" />
    </svg>
  );
}
function RepeatIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
    </svg>
  );
}
function GearIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}
function ForecastIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z" />
    </svg>
  );
}
function BillIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
    </svg>
  );
}
function TaxIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
    </svg>
  );
}
function InterestIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8L11 17l-4-4-6 6" />
    </svg>
  );
}
function ShieldIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
    </svg>
  );
}
function SignOutIcon() {
  return (
    <svg className="w-[14px] h-[14px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
    </svg>
  );
}
function ReportIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2a4 4 0 014-4h6m-6-4l4 4-4 4M3 6v12a2 2 0 002 2h6" />
    </svg>
  );
}
function CoachIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
    </svg>
  );
}
