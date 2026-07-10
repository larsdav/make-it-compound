"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { TAB_ACTIVE_CLASSES, TAB_INACTIVE_CLASSES } from "../tab-styles";

type Tab = "profile" | "branding" | "billing" | "refer";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "profile",  label: "Profile" },
  { id: "branding", label: "Branding" },
  { id: "billing",  label: "Billing" },
  { id: "refer",    label: "Refer a Coach" },
];

const ACTIVE_CLASSES = TAB_ACTIVE_CLASSES;
const INACTIVE_CLASSES = TAB_INACTIVE_CLASSES;

/**
 * Tab nav for /coach/settings. Four tabs are `?tab=` query params on this
 * route (active state comes from the server-resolved `activeTab`); the fifth,
 * Methodology, is a genuinely separate route (`/coach/settings/methodology`)
 * so its active state is derived client-side from the current pathname
 * instead — this is a client component specifically so `usePathname()` is
 * available (the settings page itself stays a server component).
 */
export default function SettingsTabNav({ activeTab }: { activeTab: Tab }) {
  const pathname = usePathname();
  const onMethodology = pathname === "/coach/settings/methodology";

  return (
    <nav className="flex gap-1 mb-8 border-b border-stone-200 dark:border-white/8" aria-label="Settings sections">
      {TABS.map(({ id, label }) => {
        const isActive = !onMethodology && activeTab === id;
        return (
          <Link
            key={id}
            href={id === "profile" ? "/coach/settings" : `/coach/settings?tab=${id}`}
            className={`px-4 py-2.5 text-sm font-semibold rounded-t-lg -mb-px border-b-2 transition-colors ${
              isActive ? ACTIVE_CLASSES : INACTIVE_CLASSES
            }`}
            aria-current={isActive ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
      {/* Dedicated route, not a ?tab= — deep-linkable from client panels. */}
      <Link
        href="/coach/settings/methodology"
        className={`px-4 py-2.5 text-sm font-semibold rounded-t-lg -mb-px border-b-2 transition-colors ${
          onMethodology ? ACTIVE_CLASSES : INACTIVE_CLASSES
        }`}
        aria-current={onMethodology ? "page" : undefined}
      >
        Methodology
      </Link>
    </nav>
  );
}
