import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getEnvAsync } from "@/lib/cf-context";
import { loadPublicWrappedSnapshot, type WrappedShareSnapshot } from "@/lib/mutations";
import { track } from "@/lib/analytics/track";

/**
 * /wrapped/share/[token] — the PUBLIC Compound Wrapped page (growth WS-14
 * follow-on). Logged-out, marketing-quality, and privacy-bounded by
 * construction: it renders ONLY the frozen whitelisted snapshot stored at
 * share time (lib/mutations/wrapped-share.ts — counts, percentages,
 * booleans, method label, superlatives; NEVER dollar amounts, account/
 * merchant/category names, or the sharer's name). Unknown or revoked tokens
 * → notFound() (404). Noindex: these are personal share links, not SEO
 * surfaces. Signup CTA carries utm_source=wrapped-share.
 */

export const dynamic = "force-dynamic";

interface Params {
  token: string;
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { token } = await params;
  const env  = await getEnvAsync();
  const snap = await loadPublicWrappedSnapshot(env, token);
  if (!snap) {
    return { title: "Wrapped Not Found", robots: { index: false, follow: false } };
  }
  // Least-sensitive stat for the preview: months of activity (a count).
  const description = `${snap.monthsActive} months of showing up for the budget — see what compounded. Tracked with Make It Compound.`;
  return {
    title:  `My ${snap.year} money wins — Compound Wrapped`,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      title:       `My ${snap.year} money wins`,
      description,
      siteName:    "Make It Compound",
      images:      [{ url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" }],
    },
  };
}

export default async function PublicWrappedSharePage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { token } = await params;
  const env  = await getEnvAsync();
  const snap = await loadPublicWrappedSnapshot(env, token);
  if (!snap) notFound();

  track(env, "wrapped_share_viewed", { metadata: { year: String(snap.year) } });

  const tiles = buildTiles(snap);
  const signupHref = `/signup?utm_source=wrapped-share&utm_medium=share-link&utm_campaign=wrapped-${snap.year}`;

  return (
    <main className="min-h-screen bg-brand-cream py-10 px-4 sm:px-6">
      <div className="max-w-2xl mx-auto space-y-6">
        {/* Hero — deliberate decorative brand gradient. */}
        <div className="rounded-3xl bg-gradient-deep-evergreen p-8 sm:p-10 text-white">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-gold mb-2">
            Compound Wrapped
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold leading-tight">
            My {snap.year} money wins
          </h1>
          <p className="mt-3 text-white/75 leading-relaxed">
            {snap.monthsActive} months of small, unglamorous money decisions —
            here&apos;s what they added up to.
          </p>
          {snap.superlatives.length > 0 && (
            <ul className="mt-5 flex flex-wrap gap-2">
              {snap.superlatives.map((s) => (
                <li
                  key={s}
                  className="text-xs font-semibold px-3 py-1.5 rounded-full bg-white/10 text-brand-gold"
                >
                  {s}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {tiles.map((t) => (
            <div key={t.label} className="bg-white rounded-2xl shadow-sm p-6">
              <p className="text-xs text-gray-500 uppercase tracking-wide mb-1">{t.label}</p>
              <p className="text-2xl font-bold text-brand-black leading-snug">{t.value}</p>
              {t.sub && <p className="text-xs text-gray-500 mt-1">{t.sub}</p>}
            </div>
          ))}
        </div>

        {/* CTA — the acquisition moment. */}
        <div className="bg-white rounded-2xl shadow-sm p-6 sm:p-8 text-center">
          <h2 className="text-lg font-bold text-brand-black mb-2">
            Want a year like this?
          </h2>
          <p className="text-sm text-gray-600 mb-5 leading-relaxed">
            Compound is the budgeting app for middle-income families — small
            wins, added up on purpose.
          </p>
          <Link
            href={signupHref}
            className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-brand-green text-white font-semibold text-sm sm:text-base hover:bg-brand-green/85 min-h-[44px]"
          >
            Start your own Wrapped year
          </Link>
        </div>

        <p className="text-xs text-gray-400 text-center leading-relaxed">
          Shared by a Compound member. This page shows milestones only — never
          balances, dollar amounts, accounts, merchants, or categories — and
          was frozen when it was shared. The member can turn it off at any
          time.{" "}
          <Link href="/" className="underline hover:text-brand-green">
            makeitcompound.com
          </Link>
        </p>
      </div>
    </main>
  );
}

function buildTiles(snap: WrappedShareSnapshot): Array<{ label: string; value: string; sub?: string }> {
  const tiles: Array<{ label: string; value: string; sub?: string }> = [
    {
      label: "Months on budget",
      value: String(snap.monthsActive),
      sub:   `${snap.transactionCount.toLocaleString("en-US")} transactions tracked`,
    },
  ];
  if (snap.savingsRatePct !== null) {
    tiles.push({ label: "Savings rate", value: `${snap.savingsRatePct}%`, sub: "of tracked income kept" });
  }
  if (snap.goalsCompletedCount > 0) {
    tiles.push({
      label: "Goals completed",
      value: String(snap.goalsCompletedCount),
      sub:   "set on purpose, hit on purpose",
    });
  }
  if (snap.paidDownDebt) {
    tiles.push({ label: "Debt", value: "Paid down", sub: "every payment counted" });
  }
  if (snap.netWorthGrew !== null) {
    tiles.push({
      label: "Net worth",
      value: snap.netWorthGrew ? "↑ Grew" : "Tracked honestly",
      sub:   snap.netWorthGrew ? "moving the right direction" : "that's the first step",
    });
  }
  if (snap.winsCelebrated > 0) {
    tiles.push({ label: "Wins celebrated", value: String(snap.winsCelebrated) });
  }
  if (snap.methodLabel) {
    tiles.push({ label: "Budgeting style", value: snap.methodLabel });
  }
  return tiles;
}
