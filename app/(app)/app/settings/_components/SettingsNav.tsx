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
  { href: "/app/settings/coach",         label: "Coach",         match: "prefix" },
  { href: "/app/settings/billing",       label: "Billing",       match: "prefix" },
  { href: "/app/settings/categories",    label: "Categories",    match: "prefix" },
  { href: "/app/settings/rules",         label: "Rules",         match: "prefix" },
  { href: "/app/settings/data",          label: "Data & privacy", match: "prefix" },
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
                      ? "bg-brand-green/10 text-brand-green dark:bg-brand-green/15"
                      : "text-slate-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-gray-800 hover:text-brand-black dark:hover:text-white"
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
                      ? "bg-brand-green text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-gray-800"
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
