import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublicCoachBySlug } from "@/lib/coach/slug";
import { r2Url } from "@/lib/r2-public-url";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { PRICE_MONTHLY_USD } from "@/app/(main)/_home/pricing-constants";
import Heading from "@/components/ui/Heading";
import SchedulerEmbed from "@/components/coach/SchedulerEmbed";
import JsonLd from "@/components/seo/JsonLd";
import { SITE_URL } from "@/lib/constants";

interface Params {
  slug: string;
}

/**
 * /c/<slug> — public coach landing page.
 *
 * One-click acquisition: clients arriving from a coach's social or
 * referral link land here, see the coach's photo + bio + booking link,
 * and click "Connect with <name>" to start the signup flow with the
 * coach code pre-filled.
 *
 * 404s if the slug isn't claimed or the coach isn't approved. An approved
 * coach who has PAUSED acceptance still renders — but with a "not currently
 * accepting clients" message instead of the signup CTA, so a shared link
 * never looks broken. Indexed by search engines when accepting (different
 * from the gated app routes) so coaches get SEO value; the paused state is
 * marked noindex so we don't surface a dead-end in search.
 */

// Revalidate every 5 minutes. generateStaticParams returns [] — coach slugs
// live in D1 (getPublicCoachBySlug → compound-core), which isn't reachable at
// BUILD time, so nothing is prerendered; but the empty export is what opts a
// dynamic segment into route-level ISR at all (without it the route stays
// fully dynamic and `revalidate` never applies — verified in the build's
// route table: ƒ without it, ● with it). dynamicParams defaults to true: the
// first request for any slug renders on demand (in the Worker, where D1 IS
// available — a constant [] means build never touches D1) and ISR caches
// that result for the window below. Same 300s window as the sibling /coaches
// directory and this route's marketingCache s-maxage=300 edge policy, so a
// coach who pauses/resumes accepting clients (or unclaims their slug) drops
// off within 5 minutes instead of being frozen at whatever the first render
// saw.
export const revalidate = 300;

export function generateStaticParams(): Array<{ slug: string }> {
  return [];
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params;
  const coach = await getPublicCoachBySlug(slug);
  if (!coach) return { title: "Coach Not Found" };
  const ogImage = coach.avatarR2Key
    ? { url: r2Url(coach.avatarR2Key), width: 1200, height: 630, alt: coach.displayName }
    : { url: "/og-image.png", width: 1200, height: 630, alt: "Make It Compound" };
  return {
    title:       `${coach.displayName} — Compound coach`,
    description: coach.shortBio ?? `Work with ${coach.displayName} via Compound, the budgeting app for middle-income families.`,
    alternates:  { canonical: `/c/${slug}` },
    openGraph: {
      title:       `${coach.displayName} — Compound coach`,
      description: coach.shortBio ?? `Work with ${coach.displayName} via Compound.`,
      url:         `${SITE_URL}/c/${slug}`,
      siteName:    "Make It Compound",
      images:      [ogImage],
    },
    robots: { index: coach.acceptingClients, follow: true },
  };
}

export default async function PublicCoachLandingPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { slug } = await params;
  const coach = await getPublicCoachBySlug(slug);
  if (!coach) notFound();

  const initials = coach.displayName
    .split(/\s+/)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 2) || "?";

  const coachUrl = `${SITE_URL}/c/${slug}`;

  const personLd = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: coach.displayName,
    url: coachUrl,
    ...(coach.shortBio && { description: coach.shortBio }),
    ...(coach.avatarR2Key && { image: r2Url(coach.avatarR2Key) }),
    ...(coach.specialties.length > 0 && { knowsAbout: coach.specialties }),
    ...(coach.website && { sameAs: [coach.website] }),
  };

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: SITE_URL },
      { "@type": "ListItem", position: 2, name: "Coaches", item: `${SITE_URL}/coaches` },
      { "@type": "ListItem", position: 3, name: coach.displayName, item: coachUrl },
    ],
  };

  // Signup with this coach's code pre-filled — when the new user finishes
  // signup, the standard /auth/callback consumes the cookie and creates
  // the connection automatically (same path used by email invitations).
  const signupHref =
    `/signup?coach=${encodeURIComponent(coach.connectionCode ?? "")}` +
    `&via=${encodeURIComponent(slug)}`;

  return (
    <>
      <article className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-20">
        <header className="flex flex-col sm:flex-row sm:items-center gap-6 mb-10">
          <div className="flex-shrink-0">
            {coach.avatarR2Key ? (
              <Image
                src={r2Url(coach.avatarR2Key)}
                alt={`${coach.displayName} profile photo`}
                width={120}
                height={120}
                className="rounded-2xl object-cover w-24 h-24 sm:w-32 sm:h-32"
                priority
              />
            ) : (
              <div
                className="w-24 h-24 sm:w-32 sm:h-32 rounded-2xl bg-brand-green/15 text-brand-green flex items-center justify-center text-3xl font-bold"
                aria-hidden="true"
              >
                {initials}
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">
              Compound Coach
            </p>
            <Heading level={1} className="mb-3 break-words">
              {coach.displayName}
            </Heading>
            {coach.shortBio && (
              <p className="text-base text-gray-600 leading-relaxed">
                {coach.shortBio}
              </p>
            )}
          </div>
        </header>

        {coach.specialties.length > 0 && (
          <section className="mb-8">
            <h2 className="sr-only">Specialties</h2>
            <ul className="flex flex-wrap gap-2">
              {coach.specialties.map((s) => (
                <li
                  key={s}
                  className="text-xs font-semibold px-3 py-1 rounded-full bg-stone-100 text-gray-600"
                >
                  {s}
                </li>
              ))}
            </ul>
          </section>
        )}

        {coach.bio && (
          <section className="prose max-w-none mb-10">
            <h2 className="text-sm font-bold text-brand-black uppercase tracking-widest mb-3">
              About
            </h2>
            <div className="text-base text-gray-700 leading-relaxed whitespace-pre-wrap">
              {coach.bio}
            </div>
          </section>
        )}

        <section
          className="bg-white rounded-2xl shadow-sm p-6 sm:p-8 mb-6"
          aria-label="Get started"
        >
          {coach.acceptingClients ? (
            <>
              <Heading level={3} as="h2" className="mb-2">
                Ready to work with {coach.displayName.split(" ")[0]}?
              </Heading>
              <p className="text-sm text-gray-600 mb-3 leading-relaxed">
                Sign up for Compound and your coach will be connected automatically — no codes to copy,
                no extra steps. Free {TRIAL_DAYS}-day trial, ${PRICE_MONTHLY_USD}/month after.
              </p>
              <p className="text-xs text-gray-400 mb-5 leading-relaxed">
                Connecting gives your coach <strong>read-only</strong> access to your budgets, transactions, and accounts. They cannot make changes to your data. You can disconnect at any time from your settings.
                Make It Compound does not verify coach credentials. Coaches are not acting as fiduciaries — financial coaching is not regulated investment advice.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Link
                  href={signupHref}
                  className="inline-flex items-center justify-center px-5 py-3 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm sm:text-base hover:bg-brand-green/85 min-h-[44px]"
                >
                  Sign up &amp; connect with {coach.displayName.split(" ")[0]}
                </Link>
                {coach.bookingUrl && (
                  <SchedulerEmbed
                    bookingUrl={coach.bookingUrl}
                    mode="modal"
                    ctaLabel="Book a free intro call →"
                    className="inline-flex items-center justify-center px-5 py-3 rounded-xl border-2 border-brand-green text-brand-green font-semibold text-sm sm:text-base hover:bg-brand-green/5 min-h-[44px]"
                  />
                )}
              </div>
            </>
          ) : (
            <>
              <Heading level={3} as="h2" className="mb-2">
                {coach.displayName.split(" ")[0]} isn&apos;t accepting new clients right now
              </Heading>
              <p className="text-sm text-gray-600 mb-5 leading-relaxed">
                This coach has paused new connections. You can still start with Compound on your
                own — a free {TRIAL_DAYS}-day trial, ${PRICE_MONTHLY_USD}/month after — and connect a coach whenever you&apos;re
                ready{coach.bookingUrl ? ", or reach out to them directly below" : ""}.
              </p>
              <div className="flex flex-col sm:flex-row gap-3">
                <Link
                  href="/signup"
                  className="inline-flex items-center justify-center px-5 py-3 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm sm:text-base hover:bg-brand-green/85 min-h-[44px]"
                >
                  Start your free trial
                </Link>
                {coach.bookingUrl && (
                  <SchedulerEmbed
                    bookingUrl={coach.bookingUrl}
                    mode="modal"
                    ctaLabel={`Contact ${coach.displayName.split(" ")[0]} →`}
                    className="inline-flex items-center justify-center px-5 py-3 rounded-xl border-2 border-brand-green text-brand-green font-semibold text-sm sm:text-base hover:bg-brand-green/5 min-h-[44px]"
                  />
                )}
              </div>
            </>
          )}
          {coach.website && (
            <p className="mt-4 text-xs text-gray-500">
              <a
                href={coach.website}
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-brand-green"
              >
                {coach.website.replace(/^https?:\/\//, "")}
              </a>
            </p>
          )}
        </section>

        <p className="text-xs text-gray-400 text-center">
          <Link href="/coaches" className="underline hover:text-brand-green">
            Browse all coaches
          </Link>
          {" · "}
          Compound is a private budgeting app from{" "}
          <Link href="/" className="underline">Make It Compound</Link>.{" "}
          Already have an account?{" "}
          <Link href={`/login?coach=${encodeURIComponent(coach.connectionCode ?? "")}`} className="underline">
            Sign in
          </Link>
        </p>

      </article>
      {coach.acceptingClients && (
        <>
          <JsonLd data={personLd} />
          <JsonLd data={breadcrumbLd} />
        </>
      )}
    </>
  );
}
