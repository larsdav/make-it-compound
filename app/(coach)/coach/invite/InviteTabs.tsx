"use client";

import { useState } from "react";
import InviteForm from "./InviteForm";
import BulkInviteForm from "./BulkInviteForm";
import { TAB_ACTIVE_CLASSES, TAB_INACTIVE_CLASSES } from "../tab-styles";

type Tab = "single" | "bulk";

/**
 * Tab toggle between the two invite mechanisms (single vs. bulk) so they
 * don't stack as two always-visible Cards. Both forms stay fully functional
 * — this is purely a presentation wrapper around InviteForm/BulkInviteForm.
 */
export default function InviteTabs() {
  const [tab, setTab] = useState<Tab>("single");

  return (
    <div>
      <div role="tablist" aria-label="Invite method" className="flex gap-1 mb-5 border-b border-stone-200/70 dark:border-white/8">
        <TabButton active={tab === "single"} onClick={() => setTab("single")}>
          Invite one client
        </TabButton>
        <TabButton active={tab === "bulk"} onClick={() => setTab("bulk")}>
          Invite in bulk
        </TabButton>
      </div>

      {tab === "single" ? (
        <InviteForm />
      ) : (
        <div>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
            Migrating existing clients? Paste a list of emails or upload a CSV export from your old tool —
            we&apos;ll send each one an invitation. Up to 50 per batch.
          </p>
          <BulkInviteForm />
        </div>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`px-4 py-2.5 text-sm font-semibold rounded-t-lg -mb-px border-b-2 transition-colors min-h-[44px] ${
        active ? TAB_ACTIVE_CLASSES : TAB_INACTIVE_CLASSES
      }`}
    >
      {children}
    </button>
  );
}
