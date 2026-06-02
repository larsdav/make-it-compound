import { listSuggestedPairs } from "@/lib/transfers/pairing";
import { getEnvAsync } from "@/lib/cf-context";
import SuggestedTransferActions from "./SuggestedTransferActions";

/**
 * Server card that fetches and renders the user's pending transfer
 * suggestions inline above the transactions list. Renders nothing when
 * there are no suggestions, so the page is unaffected when the pairing
 * engine has nothing to ask about.
 */
export default async function SuggestedTransfersCard({ userId }: { userId: string }) {
  const env = await getEnvAsync();
  const suggestions = await listSuggestedPairs(userId, env, 5);
  if (suggestions.length === 0) return null;

  const fmt = (cents: number) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

  return (
    <section
      className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900/50 dark:bg-amber-950/30"
      aria-labelledby="suggested-transfers-heading"
    >
      <div className="mb-2 flex items-start justify-between gap-3">
        <div>
          <h2 id="suggested-transfers-heading" className="text-sm font-semibold text-amber-900 dark:text-amber-100">
            Possible transfers
          </h2>
          <p className="mt-0.5 text-xs text-amber-800/80 dark:text-amber-200/70">
            We found {suggestions.length} pair{suggestions.length === 1 ? "" : "s"} that look like account-to-account
            moves. Confirm to keep them out of your spending totals.
          </p>
        </div>
      </div>
      <ul className="space-y-2">
        {suggestions.map(({ pair, outflow, inflow }) => (
          <li
            key={pair.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200/70 bg-white px-3 py-2 dark:border-amber-900/40 dark:bg-neutral-900"
          >
            <div className="min-w-0 flex-1 text-sm">
              <span className="font-medium tabular-nums">{fmt(pair.amount_cents)}</span>
              <span className="ml-2 text-neutral-600 dark:text-neutral-400">
                {outflow ? `${outflow.name} (${outflow.date})` : "—"}
                {" → "}
                {inflow ? `${inflow.name} (${inflow.date})` : "—"}
              </span>
            </div>
            <SuggestedTransferActions pairId={pair.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}
