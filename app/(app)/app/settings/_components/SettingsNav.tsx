"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface Item {
  href:    string;
  label:   string;
  match:   "exact" | "prefix";
}

const ITEMS: Item[] = [
  { href: "/app/settings/account",       label: "Account",       match: "prefix" },
  { href: "/app/settings/notifications", label: "Notifications", match: "prefix" },
  { href: "/app/settings/security",      label: "Security",      match: "prefix" },
  { href: "/app/settings/household",     label: "Household",     match: "prefix" },
  { href: "/app/settings/budget-method", label: "Budget Method", match: "prefix" },
  // Budget targets are edited inline on /app/budget (2026-06-12) — the old
  // /app/settings/budget route redirects there.
  { href: "/app/settings/coach",         label: "Coach",         match: "prefix" },
  { href: "/app/settings/billing",       label: "Billing",       match: "prefix" },
  { href: "/app/settings/refer",         label: "Refer a Friend", match: "prefix" },
  { href: "/app/settings/categories",    label: "Categories",    match: "prefix" },
  { href: "/app/settings/rules",         label: "Rules",         match: "prefix" },
  { href: "/app/settings/auto-categorize", label: "Never Auto-Categorize", match: "prefix" },
  { href: "/app/settings/data",          label: "Data & Privacy", match: "prefix" },
];

export default function SettingsNav({ hideBilling = false }: { hideBilling?: boolean } = {}) {
  const pathname = usePathname();
  const items = hideBilling ? ITEMS.filter((i) => i.href !== "/app/settings/billing") : ITEMS;

  function isActive(item: Item): boolean {
    if (item.match === "exact") return pathname === item.href;
    return pathname === item.href || pathname.startsWith(`${item.href}/`);
  }

  return (
    <>
      {/* Desktop: sticky left rail */}
      <nav
        aria-label="Settings sections"
        className="hidden lg:block w-56 flex-shrink-0 sticky top-6 self-start"
      >
        <ul className="space-y-1">
          {items.map((item) => {
            const active = isActive(item);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className={`block px-3 py-2 rounded-xl text-sm font-medium transition-colors ${
                    active
                      ? "bg-brand-green/10 text-brand-green dark:bg-pine/15"
                      : "text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 hover:text-brand-black dark:hover:text-ink-50"
                  }`}
                  aria-current={active ? "page" : undefined}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Mobile + tablet: horizontal scrollable tabs */}
      <nav
        aria-label="Settings sections"
        className="lg:hidden -mx-4 sm:-mx-6 mb-2 overflow-x-auto"
      >
        <ul className="flex gap-1 px-4 sm:px-6 whitespace-nowrap">
          {items.map((item) => {
            const active = isActive(item);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className={`block px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                    active
                      ? "bg-brand-green dark:bg-pine-deep text-white"
                      : "text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750"
                  }`}
                  aria-current={active ? "page" : undefined}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
