"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import ThemeToggle from "@/components/portal/ThemeToggle";
import UserAvatar from "@/components/app/UserAvatar";

// Roles a nav item is visible to. Customer covers everyone; coach/admin
// see additional items appended to their section.
type NavRole = "customer" | "coach" | "admin";

// Sections render in this order. Items keep their section's order within.
type NavSection = "money" | "planning" | "taxes" | "account" | "staff";

const SECTION_LABELS: Record<NavSection, string> = {
  money:    "Money",
  planning: "Planning",
  taxes:    "Taxes",
  account:  "Account",
  staff:    "",  // role-gated; the label resolves to Coach or Admin at render time
};
const SECTION_ORDER: NavSection[] = ["money", "planning", "taxes", "account", "staff"];

interface NavItem {
  label:     string;
  href:      string;
  icon:      () => React.ReactElement;
  section:   NavSection;
  /** "primary" = bottom-nav on mobile; omitted = drawer only. */
  mobile?:   "primary";
  /** If set, only show when the user has one of these roles. */
  roles?:    NavRole[];
  /** Compound Plus feature — shows a "Plus" badge for base-tier users. The
   *  page itself still renders its own paywall; the badge sets expectations. */
  plus?:     boolean;
}

// Single source of truth. Mobile bottom-nav is derived from `mobile: "primary"`;
// role-gated items append to the bottom of the list at render time. Adding a
// new page = add a row here, and it shows up everywhere it should.
const NAV: NavItem[] = [
  { label: "Dashboard",    href: "/app",              icon: HomeIcon,     section: "money",    mobile: "primary" },
  { label: "Accounts",     href: "/app/accounts",     icon: BankIcon,     section: "money" },
  { label: "Transactions", href: "/app/transactions", icon: ListIcon,     section: "money",    mobile: "primary" },
  { label: "Budget",       href: "/app/budget",       icon: BudgetIcon,   section: "money",    mobile: "primary" },
  { label: "Bills",        href: "/app/bills",        icon: BillIcon,     section: "money" },

  { label: "Goals & Debts",href: "/app/goals",        icon: GoalIcon,     section: "planning", mobile: "primary" },
  { label: "Reports",      href: "/app/reports",      icon: ReportIcon,   section: "planning" },
  { label: "Progress",     href: "/app/progress",     icon: ProgressIcon, section: "planning" },
  { label: "Analytics",    href: "/app/analytics",    icon: ChartIcon,    section: "planning" },
  { label: "Forecast",     href: "/app/forecast",     icon: ForecastIcon, section: "planning" },
  { label: "Retirement",   href: "/app/retirement",   icon: ChartIcon,    section: "planning", plus: true },
  { label: "Subscriptions",href: "/app/subscriptions",icon: RepeatIcon,   section: "planning" },
  { label: "Ask Compound", href: "/app/ask",          icon: AskIcon,      section: "planning", plus: true },

  { label: "Tax Summary",  href: "/app/taxes",        icon: TaxIcon,      section: "taxes" },
  { label: "Interest Paid",href: "/app/interest",     icon: InterestIcon, section: "taxes" },
  { label: "HSA Vault",    href: "/app/hsa",          icon: VaultIcon,    section: "taxes", plus: true },
  { label: "FIRE Plan",    href: "/app/plan",         icon: FlameIcon,    section: "taxes", plus: true },

  { label: "Find a Coach",        href: "/app/find-a-coach", icon: CoachIcon,    section: "account" },
  { label: "Coach Messages", href: "/app/coach-thread", icon: CoachIcon,  section: "account" },
  { label: "Settings",     href: "/app/settings",     icon: GearIcon,     section: "account" },
  { label: "Help",         href: "/help",             icon: HelpIcon,     section: "account" },

  { label: "Coach Dashboard", href: "/coach",                 icon: ShieldIcon, section: "staff", roles: ["coach", "admin"] },
  { label: "Coach Insights",  href: "/coach/insights",        icon: ChartIcon,  section: "staff", roles: ["coach", "admin"] },
  { label: "Outreach",        href: "/coach/outreach",        icon: InviteIcon, section: "staff", roles: ["coach", "admin"] },
  { label: "Invite Clients",  href: "/coach/invite",          icon: InviteIcon, section: "staff", roles: ["coach"] },
  { label: "Payments",        href: "/coach/payments",        icon: BillIcon,   section: "staff", roles: ["coach"] },
  { label: "Coach Settings",  href: "/coach/settings",        icon: GearIcon,   section: "staff", roles: ["coach"] },
  { label: "Admin Dashboard", href: "/admin",                 icon: ShieldIcon, section: "staff", roles: ["admin"] },
  { label: "Engagement",      href: "/admin/engagement",      icon: ChartIcon,  section: "staff", roles: ["admin"] },
  { label: "My Clients",      href: "/admin/clients",         icon: CoachIcon,  section: "staff", roles: ["admin"] },
  { label: "Coaches",         href: "/admin/coaches",         icon: CoachIcon,  section: "staff", roles: ["admin"] },
  { label: "Coach Applications", href: "/admin/coaches/applications", icon: CoachIcon, section: "staff", roles: ["admin"] },
  { label: "All Users",       href: "/admin/users",           icon: ListIcon,   section: "staff", roles: ["admin"] },
  { label: "Subscriptions",   href: "/admin/subscriptions",   icon: RepeatIcon, section: "staff", roles: ["admin"] },
  { label: "Recurring Streams", href: "/admin/recurring-streams", icon: RepeatIcon, section: "staff", roles: ["admin"] },
  { label: "Testimonials",   href: "/admin/testimonials",    icon: ReportIcon, section: "staff", roles: ["admin"] },
  { label: "Audit Log",       href: "/admin/audit",           icon: ReportIcon, section: "staff", roles: ["admin"] },
  { label: "Orphaned Items",  href: "/admin/orphaned-items",  icon: BankIcon,   section: "staff", roles: ["admin"] },
  { label: "Legacy Invites",  href: "/admin/invites",         icon: InviteIcon, section: "staff", roles: ["admin"] },
];

/** Active when the path matches exactly OR is a descendant (with root carve-outs). */
function isActiveRoute(pathname: string, href: string): boolean {
  if (pathname === href) return true;
  // Root routes (/app, /coach, /admin) need exact match so sub-pages don't
  // also light up the root dashboard item.
  if (href === "/app" || href === "/coach" || href === "/admin") return false;
  return pathname.startsWith(href);
}

/**
 * `/admin*` is fronted by Cloudflare Access. Next's RSC prefetch of these Links
 * gets 302'd to the Access login host on a lapsed session, which fires a
 * connect-src CSP report (the blockedUri is masked to the same-origin
 * `/admin?_rsc=…`). Prefetch is wasted on an Access-gated route anyway, so we
 * disable it at the source rather than allowlisting Access redirect hosts in
 * the CSP (lib/csp.ts) — that was whack-a-mole. (2026-06-08)
 */
function isAccessGated(href: string): boolean {
  return href === "/admin" || href.startsWith("/admin/");
}

function visibleFor(role: NavRole): NavItem[] {
  // Admin can access every coach route via admin-bypass, so surface coach
  // items in the nav too. Otherwise standard role match.
  return NAV.filter((item) => {
    if (!item.roles) return true;
    if (item.roles.includes(role)) return true;
    if (role === "admin" && item.roles.includes("coach")) return true;
    return false;
  });
}

// Simple tooltip that appears to the right of an icon in collapsed mode.
function Tooltip({ label }: { label: string }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-3 px-2.5 py-1.5 bg-gray-900 dark:bg-ink-700 text-white text-xs font-medium rounded-lg whitespace-nowrap opacity-0 group-hover/tip:opacity-100 transition-opacity z-[200] shadow-lg"
    >
      {label}
      <span className="absolute right-full top-1/2 -translate-y-1/2 border-[5px] border-transparent border-r-gray-900 dark:border-r-white/5" />
    </div>
  );
}

interface NavLinksProps {
  pathname: string;
  isAdmin: boolean;
  isCoach: boolean;
  isPlus: boolean;
  userEmail: string;
  userFullName: string | null;
  avatarKey: string | null;
  collapsed: boolean;
  onNavigate?: () => void;
  onSignOut: () => void;
}

function NavLinks({ pathname, isAdmin, isCoach, isPlus, userEmail, userFullName, avatarKey, collapsed, onNavigate, onSignOut }: NavLinksProps) {
  const role: NavRole = isAdmin ? "admin" : isCoach ? "coach" : "customer";
  const items = visibleFor(role);
  const showSwitcher = isCoach || isAdmin;

  // Collapsible section state. A section renders if it's in openSections OR
  // contains the active route (so navigating never hides the current page).
  // Persisted in localStorage so state survives page reloads.
  const [openSections, setOpenSections] = useState<Set<NavSection>>(new Set);
  useEffect(() => {
    try {
      const stored = localStorage.getItem("mic-sidebar-open-sections");
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (stored) setOpenSections(new Set(JSON.parse(stored) as NavSection[]));
    } catch { /* noop */ }
  }, []);

  function toggleSection(section: NavSection) {
    setOpenSections(prev => {
      const next = new Set(prev);
      if (next.has(section)) next.delete(section); else next.add(section);
      try { localStorage.setItem("mic-sidebar-open-sections", JSON.stringify([...next])); } catch { /* noop */ }
      return next;
    });
  }

  function isSectionOpen(section: NavSection, sectionItems: NavItem[]) {
    return openSections.has(section) || sectionItems.some(i => isActiveRoute(pathname, i.href));
  }

  // Derive context from pathname so the switcher stays in sync with navigation.
  // Admins see three contexts (client / coach / admin); coaches see two.
  type NavContext = "client" | "coach" | "admin";
  const navContext: NavContext = pathname.startsWith("/admin")
    ? "admin"
    : pathname.startsWith("/coach")
      ? "coach"
      : "client";

  // Show only the items that belong to the active context. In staff sections,
  // separate coach-path items from admin-path items by URL prefix so the
  // Coaching pill never includes /admin links and vice versa.
  const contextItems = showSwitcher
    ? items.filter((i) => {
        if (navContext === "client") return i.section !== "staff";
        if (i.section !== "staff") return false;
        if (navContext === "admin") return i.href.startsWith("/admin");
        return i.href.startsWith("/coach");
      })
    : items;

  // Group items by section preserving SECTION_ORDER. Empty sections drop out.
  const grouped: { section: NavSection; items: NavItem[] }[] = SECTION_ORDER
    .map((section) => ({ section, items: contextItems.filter((i) => i.section === section) }))
    .filter((g) => g.items.length > 0);

  return (
    <>
      <nav aria-label="Portal navigation" className="flex-1 py-4 overflow-y-auto overflow-x-hidden">

        {/* ── Context switcher (coaches + admins only) ── */}
        {showSwitcher && (() => {
          const tabs: { ctx: NavContext; href: string; label: string; icon: () => React.ReactElement }[] = [
            { ctx: "client", href: "/app",    label: "My Finances", icon: HomeIcon   },
            ...(isCoach || isAdmin ? [{ ctx: "coach" as const, href: "/coach", label: "Coaching", icon: CoachIcon }] : []),
            ...(isAdmin            ? [{ ctx: "admin" as const, href: "/admin", label: "Admin",    icon: ShieldIcon }] : []),
          ];
          return collapsed ? (
            // Icon-only switcher in collapsed mode
            <div className="flex flex-col items-center gap-1 mb-4 px-2">
              {tabs.map(({ ctx, href, label, icon: Icon }) => {
                const active = navContext === ctx;
                const isStaff = ctx !== "client";
                const cls = isStaff
                  ? active ? "bg-amber-100 dark:bg-ink-700 text-amber-700 dark:text-brand-gold-light" : "text-gray-500 dark:text-ink-50/65 hover:bg-amber-50 dark:hover:bg-ink-750 hover:text-amber-700 dark:hover:text-brand-gold-light"
                  : active ? "bg-stone-200 dark:bg-ink-700 text-brand-black dark:text-ink-50" : "text-gray-500 dark:text-ink-50/65 hover:bg-stone-100 dark:hover:bg-ink-750";
                return (
                  <div key={ctx} className="relative group/tip w-full">
                    <Link
                      href={href}
                      onClick={onNavigate}
                      aria-label={label}
                      prefetch={isAccessGated(href) ? false : undefined}
                      className={`flex items-center justify-center h-9 w-9 mx-auto rounded-xl transition-all ${cls}`}
                    >
                      <Icon />
                    </Link>
                    <Tooltip label={label} />
                  </div>
                );
              })}
            </div>
          ) : (
            // Full-width pill switcher in expanded mode
            <div className="flex rounded-xl bg-stone-100 dark:bg-ink-750 p-1 mb-4 mx-3" role="tablist" aria-label="Navigation context">
              {tabs.map(({ ctx, href, label }) => {
                const active = navContext === ctx;
                const isStaff = ctx !== "client";
                const cls = active
                  ? isStaff
                    ? "bg-white dark:bg-ink-700 text-amber-700 dark:text-brand-gold-light shadow-sm"
                    : "bg-white dark:bg-ink-700 text-brand-black dark:text-ink-50 shadow-sm"
                  : "text-gray-600 dark:text-ink-50/65 hover:text-gray-700 dark:hover:text-ink-50/80";
                return (
                  <Link
                    key={ctx}
                    href={href}
                    onClick={onNavigate}
                    role="tab"
                    aria-selected={active}
                    prefetch={isAccessGated(href) ? false : undefined}
                    className={`flex-1 text-center text-xs font-semibold py-1.5 rounded-lg transition-all ${cls}`}
                  >
                    {label}
                  </Link>
                );
              })}
            </div>
          );
        })()}

        {/* ── Nav sections ── */}
        {grouped.map(({ section, items: sectionItems }, idx) => {
          const isStaff = section === "staff";
          // Staff items only ever render once the switcher has narrowed to a
          // single staff context (Coach tab or Admin tab — see contextItems
          // above), so a small "Coach"/"Admin" label here sub-groups the
          // roster without duplicating the switcher's own big pill label.
          const label = isStaff ? (navContext === "admin" ? "Admin" : "Coach") : SECTION_LABELS[section];
          // Sections with a label can be collapsed when the sidebar is expanded.
          const canCollapse = !!label && !collapsed;
          const sectionOpen = !canCollapse || isSectionOpen(section, sectionItems);
          return (
            <div
              key={section}
              className={`${idx > 0 ? "mt-3 pt-3 border-t border-stone-100 dark:border-white/8" : ""} ${collapsed ? "px-2" : "px-3"}`}
            >
              {/* Section label — toggle button when expanded, hidden when collapsed */}
              {label && !collapsed && (
                <button
                  type="button"
                  onClick={() => toggleSection(section)}
                  aria-expanded={sectionOpen}
                  className="w-full flex items-center justify-between px-3 pb-1.5 pt-0.5 text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest hover:text-gray-500 dark:hover:text-ink-50/65 transition-colors group/sec"
                >
                  {label}
                  <svg
                    aria-hidden="true"
                    className={`w-3 h-3 transition-transform duration-200 ${sectionOpen ? "rotate-180" : ""}`}
                    fill="none" stroke="currentColor" viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              )}

              {sectionOpen && <div className="space-y-0.5">
                {sectionItems.map((item) => {
                  const { label: itemLabel, href, icon: Icon } = item;
                  const active = isActiveRoute(pathname, href);
                  // Plus features get a badge for base users (the page still
                  // shows its own paywall — this just sets expectations).
                  const showPlus = !!item.plus && !isPlus;

                  if (collapsed) {
                    const iconColorClass = isStaff
                      ? active ? "bg-brand-gold/10 text-amber-700 dark:text-brand-gold-light" : "text-gray-500 dark:text-ink-50/65 hover:bg-amber-50 dark:hover:bg-ink-750 hover:text-amber-700 dark:hover:text-brand-gold-light"
                      : active ? "bg-brand-green dark:bg-pine-deep text-white" : "text-gray-500 dark:text-ink-50/65 hover:bg-stone-100 dark:hover:bg-ink-750 hover:text-brand-green";
                    return (
                      <div key={href} className="relative group/tip">
                        <Link
                          href={href}
                          onClick={onNavigate}
                          aria-label={showPlus ? `${itemLabel} (Plus)` : itemLabel}
                          aria-current={active ? "page" : undefined}
                          prefetch={isAccessGated(href) ? false : undefined}
                          className={`flex items-center justify-center h-9 w-9 mx-auto rounded-xl transition-colors ${iconColorClass}`}
                        >
                          <Icon />
                        </Link>
                        {showPlus && (
                          <span aria-hidden="true" className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-gold ring-2 ring-white dark:ring-ink-800" />
                        )}
                        <Tooltip label={showPlus ? `${itemLabel} · Plus` : itemLabel} />
                      </div>
                    );
                  }

                  const baseClass = "flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors group";
                  const stateClass = isStaff
                    ? active ? "bg-brand-gold/10 text-amber-700 dark:text-brand-gold-light" : "text-gray-600 dark:text-ink-50/80 hover:bg-amber-50 dark:hover:bg-ink-750 hover:text-amber-700 dark:hover:text-brand-gold-light"
                    : active ? "bg-brand-green dark:bg-pine-deep text-white" : "text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 hover:text-brand-black dark:hover:text-ink-50";
                  const iconClass = isStaff
                    ? "text-amber-700 dark:text-brand-gold-light"
                    : active ? "text-white" : "text-gray-500 dark:text-ink-50/65 group-hover:text-brand-green transition-colors";
                  return (
                    <Link
                      key={href}
                      href={href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      prefetch={isAccessGated(href) ? false : undefined}
                      className={`${baseClass} ${stateClass}`}
                    >
                      <span aria-hidden="true" className={iconClass}><Icon /></span>
                      {itemLabel}
                      {showPlus && (
                        <span className={`ml-auto inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${active ? "bg-white/20 text-white" : "bg-gradient-gold text-white"}`}>
                          Plus
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>}
            </div>
          );
        })}
      </nav>

      {/* ── User footer ── */}
      {collapsed ? (
        <div className="border-t border-stone-100 dark:border-white/8 py-4 flex flex-col items-center gap-3">
          <div className="relative group/tip">
            <div className="cursor-default">
              <UserAvatar avatarKey={avatarKey} email={userEmail} name={userFullName} size={32} />
            </div>
            <Tooltip label={userEmail} />
          </div>
          <div className="relative group/tip">
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign Out"
              className="flex items-center justify-center w-8 h-8 rounded-lg text-gray-500 dark:text-ink-50/65 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
            >
              <SignOutIcon />
            </button>
            <Tooltip label="Sign Out" />
          </div>
          <ThemeToggle />
        </div>
      ) : (
        <div className="border-t border-stone-100 dark:border-white/8 px-4 py-4">
          <div className="flex items-center gap-3 mb-3">
            <UserAvatar avatarKey={avatarKey} email={userEmail} name={userFullName} size={32} />
            <p className="text-xs text-gray-500 dark:text-ink-50/65 truncate min-w-0">{userEmail}</p>
          </div>
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onSignOut}
              className="flex items-center gap-2 text-xs text-gray-500 dark:text-ink-50/65 hover:text-rose-500 transition-colors py-1.5 -my-1.5"
            >
              <SignOutIcon />
              Sign Out
            </button>
            <ThemeToggle />
          </div>
          <p className="mt-3 text-[10px] leading-snug text-gray-500 dark:text-ink-50/65">
            Compound is a budgeting tool, not financial advice.{" "}
            <Link
              href="/disclaimer"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:text-brand-green transition-colors"
            >
              Disclaimer
            </Link>
          </p>
        </div>
      )}
    </>
  );
}

export default function PortalSidebar({
  isAdmin,
  isCoach = false,
  isPlus = true,
  userEmail,
  userFullName = null,
  avatarKey = null,
  coachBranding = null,
}: {
  isAdmin: boolean;
  isCoach?: boolean;
  isPlus?: boolean;
  userEmail: string;
  userFullName?: string | null;
  avatarKey?: string | null;
  coachBranding?: { displayName: string; brandTagline: string | null; logoUrl: string | null } | null;
}) {
  const pathname = usePathname();
  // Coach white-label only applies inside the client portal (/app/*). Coaches
  // and admins viewing their own dashboards keep the Compound header.
  const inClientPortal = !pathname.startsWith("/coach") && !pathname.startsWith("/admin");
  const branding = inClientPortal ? coachBranding : null;
  const portalSubtitle = pathname.startsWith("/coach")
    ? "Coach Dashboard"
    : pathname.startsWith("/admin")
      ? "Admin Console"
      : branding
        ? (branding.brandTagline || `Coached by ${branding.displayName}`)
        : "Client Portal";

  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  // Restore collapsed state from localStorage after mount. The cascading re-render
  // is intentional — we can't read localStorage during SSR without a hydration
  // mismatch, and a cookie round-trip just for sidebar width isn't worth it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (localStorage.getItem("mic-sidebar-collapsed") === "true") setCollapsed(true);
  }, []);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem("mic-sidebar-collapsed", String(next));
  }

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
      {/* Mobile bottom nav */}
      <nav aria-label="Mobile navigation" className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-ink-800 border-t border-stone-200 dark:border-white/5 flex items-stretch h-16 safe-area-bottom">
        {NAV.filter((n) => n.mobile === "primary").map(({ label, href, icon: Icon }) => {
          const active = isActiveRoute(pathname, href);
          const shortLabel = ({
            "/app":              "Home",
            "/app/transactions": "Spend",
            "/app/budget":       "Budget",
            "/app/goals":        "Goals",
          } as Record<string, string>)[href] ?? label;
          return (
            <Link
              key={href}
              href={href}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors ${
                active ? "text-brand-green dark:text-emerald-400" : "text-gray-500 dark:text-ink-50/65 hover:text-gray-600 dark:hover:text-ink-50/80"
              }`}
              aria-current={active ? "page" : undefined}
            >
              <span className={active ? "text-brand-green dark:text-emerald-400" : ""} aria-hidden="true"><Icon /></span>
              {shortLabel}
            </Link>
          );
        })}
        <button
          ref={moreButtonRef}
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={mobileOpen}
          className="flex-1 flex flex-col items-center justify-center gap-0.5 text-xs font-medium text-gray-500 dark:text-ink-50/65 hover:text-gray-600 dark:hover:text-ink-50/80 transition-colors"
        >
          <span aria-hidden="true"><HamburgerIcon /></span>
          More
        </button>
      </nav>

      {/* Desktop sidebar */}
      <aside
        aria-label="Main navigation"
        className={`hidden lg:flex flex-col shrink-0 bg-white dark:bg-ink-800 border-r border-stone-200 dark:border-white/5 min-h-screen sticky top-0 h-screen overflow-y-auto transition-[width] duration-200 ease-in-out ${
          collapsed ? "w-[60px]" : "w-60"
        }`}
      >
        {/* Sidebar header */}
        <div className={`border-b border-stone-100 dark:border-white/8 flex items-center shrink-0 ${collapsed ? "justify-center py-[18px] px-2" : "px-5 py-5 gap-2"}`}>
          {collapsed ? (
            // Collapsed: coach logo (if white-labelled) else the "C" monogram
            <Link href="/app" aria-label={branding?.logoUrl ? branding.displayName : "Make It Compound"} className="text-base font-bold text-brand-green dark:text-emerald-400">
              {branding?.logoUrl ? (
                <Image
                  src={branding.logoUrl}
                  alt={branding.displayName}
                  width={32}
                  height={32}
                  unoptimized
                  className="h-7 w-7 object-contain"
                />
              ) : (
                <Image
                  src="/icon-simple.svg"
                  alt="Make It Compound"
                  width={28}
                  height={28}
                  unoptimized
                  className="h-7 w-7 object-contain"
                />
              )}
            </Link>
          ) : (
            <Link href="/app" className="flex-1 min-w-0 block">
              {branding?.logoUrl ? (
                <Image
                  src={branding.logoUrl}
                  alt={branding.displayName}
                  width={160}
                  height={32}
                  unoptimized
                  className="h-7 w-auto max-w-[160px] object-contain object-left"
                />
              ) : (
                <>
                  {/* Ink wordmark for light mode, off-white for dark. */}
                  <Image
                    src="/logo-horizontal.svg"
                    alt="Make It Compound"
                    width={636}
                    height={162}
                    unoptimized
                    className="h-7 w-auto dark:hidden"
                  />
                  <Image
                    src="/logo-horizontal-reversed.svg"
                    alt="Make It Compound"
                    width={636}
                    height={162}
                    unoptimized
                    className="hidden h-7 w-auto dark:block"
                  />
                </>
              )}
              <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{portalSubtitle}</span>
            </Link>
          )}
          {/* Collapse toggle */}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`shrink-0 flex items-center justify-center w-6 h-6 rounded-md text-gray-500 dark:text-ink-50/65 hover:bg-stone-100 dark:hover:bg-ink-750 hover:text-gray-600 dark:hover:text-ink-50/80 transition-colors ${collapsed ? "mt-1" : ""}`}
          >
            {collapsed ? <ChevronRightIcon /> : <ChevronLeftIcon />}
          </button>
        </div>

        <NavLinks
          pathname={pathname}
          isAdmin={isAdmin}
          isCoach={isCoach}
          isPlus={isPlus}
          userEmail={userEmail}
          userFullName={userFullName}
          avatarKey={avatarKey}
          collapsed={collapsed}
          onSignOut={signOut}
        />
      </aside>

      {/* Mobile top bar */}
      <div className="lg:hidden fixed top-0 left-0 right-0 z-40 bg-white dark:bg-ink-800 border-b border-stone-200 dark:border-white/5 h-14 flex items-center px-4 gap-3">
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          className="p-2 rounded-lg text-gray-500 dark:text-ink-50/65 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
          aria-label="Open menu"
        >
          <HamburgerIcon />
        </button>
        <Link href="/app" className="block min-w-0" aria-label={branding?.logoUrl ? branding.displayName : "Make It Compound"}>
          {branding?.logoUrl ? (
            <Image
              src={branding.logoUrl}
              alt={branding.displayName}
              width={140}
              height={28}
              unoptimized
              className="h-6 w-auto max-w-[140px] object-contain object-left"
            />
          ) : (
            <>
              <Image
                src="/logo-horizontal.svg"
                alt="Make It Compound"
                width={636}
                height={162}
                unoptimized
                className="h-6 w-auto dark:hidden"
              />
              <Image
                src="/logo-horizontal-reversed.svg"
                alt="Make It Compound"
                width={636}
                height={162}
                unoptimized
                className="hidden h-6 w-auto dark:block"
              />
            </>
          )}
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
        className={`lg:hidden fixed inset-y-0 left-0 z-50 w-72 bg-white dark:bg-ink-800 flex flex-col transform transition-transform duration-300 ease-in-out ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        aria-hidden={!mobileOpen}
      >
        <div className="px-5 py-4 border-b border-stone-100 dark:border-white/8 flex items-center justify-between shrink-0">
          <Link href="/app" onClick={() => setMobileOpen(false)} className="min-w-0">
            {branding?.logoUrl ? (
              <Image
                src={branding.logoUrl}
                alt={branding.displayName}
                width={160}
                height={32}
                unoptimized
                className="h-7 w-auto max-w-[160px] object-contain object-left"
              />
            ) : (
              <>
                <Image
                  src="/logo-horizontal.svg"
                  alt="Make It Compound"
                  width={636}
                  height={162}
                  unoptimized
                  className="h-7 w-auto dark:hidden"
                />
                <Image
                  src="/logo-horizontal-reversed.svg"
                  alt="Make It Compound"
                  width={636}
                  height={162}
                  unoptimized
                  className="hidden h-7 w-auto dark:block"
                />
              </>
            )}
            <span className="block text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{portalSubtitle}</span>
          </Link>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="p-2 rounded-lg text-gray-500 dark:text-ink-50/65 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
            aria-label="Close menu"
          >
            <XIcon />
          </button>
        </div>
        {/* Mobile drawer always uses expanded layout (collapsed = false) */}
        <NavLinks
          pathname={pathname}
          isAdmin={isAdmin}
          isCoach={isCoach}
          isPlus={isPlus}
          userEmail={userEmail}
          userFullName={userFullName}
          avatarKey={avatarKey}
          collapsed={false}
          onNavigate={() => setMobileOpen(false)}
          onSignOut={signOut}
        />
      </div>
    </>
  );
}

// ── Icons ────────────────────────────────────────────────────────────────────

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
function ChevronLeftIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
    </svg>
  );
}
function ChevronRightIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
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
function AskIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 20l1.5-3.5" />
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
function VaultIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 10-8 0v2" />
    </svg>
  );
}
function FlameIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.048 8.287 8.287 0 009 9.6a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18a3.75 3.75 0 00.495-7.468 5.99 5.99 0 00-1.925 3.547 5.975 5.975 0 01-2.133-1.001A3.75 3.75 0 0012 18z" />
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
function ProgressIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.196-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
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
function HelpIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093M12 17h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}
function InviteIcon() {
  return (
    <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
    </svg>
  );
}
