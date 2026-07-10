"use client";

import dynamic from "next/dynamic";

// react-plaid-link is ~490 KB minified — same lazy-load strategy as
// AccountsManager so the header CTA doesn't put the chunk on the
// /app/accounts critical path.
const PlaidLinkButton = dynamic(
  () => import("@/components/plaid/PlaidLinkButton").then((m) => m.PlaidLinkButton),
  {
    ssr: false,
    loading: () => (
      <button
        type="button"
        disabled
        className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold opacity-50"
      >
        Connect a Bank
      </button>
    ),
  },
);

/**
 * The persistent "Connect a Bank" CTA in the /app/accounts PageHeader action
 * slot (2026-07-10 UI audit: the primary action lived only in a card below
 * the fold; the header now carries it like Transactions/Analytics do).
 * Client wrapper because `dynamic({ ssr: false })` can't run in the server
 * page component.
 */
export default function ConnectBankHeaderButton() {
  return (
    <PlaidLinkButton
      label="Connect a Bank"
      className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
    />
  );
}
