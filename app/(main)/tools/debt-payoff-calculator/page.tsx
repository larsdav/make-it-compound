import { permanentRedirect } from "next/navigation";

/**
 * /tools/debt-payoff-calculator → /resources/debt-payoff-calculator (308).
 *
 * The full debt payoff calculator (multi-debt rows with balance/APR/minimum,
 * extra-payment input, avalanche vs snowball comparison with payoff dates and
 * total interest, and the "which should you pick" explainer) already ships at
 * /resources/debt-payoff-calculator (growth WS-2, 2026-07-07) — it's in the
 * sitemap and indexed there. Publishing a second copy under /tools would
 * split/cannibalize its ranking, so the /tools path exists only as a
 * permanent redirect to the canonical page. The /tools index links to the
 * canonical URL directly; this route just catches type-ins and future links.
 */
export default function ToolsDebtPayoffCalculatorRedirect(): never {
  permanentRedirect("/resources/debt-payoff-calculator");
}
