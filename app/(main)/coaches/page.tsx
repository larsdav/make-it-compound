import type { Metadata } from "next";
import Link from "next/link";
import PageHero from "@/components/layout/PageHero";
import JsonLd from "@/components/seo/JsonLd";
import { getEnvAsync } from "@/lib/cf-context";
import { r2Url } from "@/lib/r2-public-url";
import { SITE_URL } from "@/lib/constants";

export const metadata: Metadata = {
  title: "Find a Financial Coach",
  description:
    "Browse vetted financial coaches on Make It Compound — real humans who see your actual numbers (read-only, fully logged) and help you make a budget stick. Every coach is application-reviewed before listing.",
  alternates: { canonical: "/coaches" },
};

// Revalidate every 5 minutes. Without this the page is static-by-default
// (PPR/cacheComponents is off) and prerenders at build time — where the D1
// binding is unavailable, so it would freeze as the empty "directory is
// filling up" state forever. A short ISR window lets the request-time coach
// read populate and lets paused coaches drop off within 5 min. The 300s value
// mirrors the marketingCache s-maxage=300 window used for the sibling marketing
// pages (next.config.ts); an ISR page emits an equivalent s-maxage of its own.
export const revalidate = 300;

interface CoachRow {
  display_name:          string;
  short_bio:             string | null;
  bio:                   string | null;
  specialties:           string;
  public_slug:           string;
  avatar_r2_key:         string | null;
  profile_avatar_r2_key: string | null;
}

/**
 * /coaches — PUBLIC, indexable coach directory (growth WS-10, D3a decided
 * 2026-07-07). Lists coaches under the consent they already gave: the same
 * `is_accepting_clients` flag that makes their /c/[slug] page indexable
 * (a paused coach drops off both surfaces together). Only coaches who have
 * claimed a public slug appear — the card links to their landing page.
 *
 * The in-app gated directory (/app/find-a-coach) stays separate: it carries
 * logged-in context (connect flows, contextual nudges) this page can't.
 * Marketing-layout page → no session read, edge-cacheable; the D1 read is
 * wrapped so a build-time render degrades to an empty (hidden) grid.
 */
export default async function PublicCoachDirectoryPage() {
  let coaches: Array<{
    slug: string;
    name: string;
    bio: string;
    specialties: string[];
    avatarUrl: string | null;
  }> = [];

  try {
    const env = await getEnvAsync();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT cp.display_name, cp.short_bio, cp.bio, cp.specialties, cp.public_slug,
                cp.avatar_r2_key, p.avatar_r2_key AS profile_avatar_r2_key
         FROM coach_profiles cp
         LEFT JOIN profiles p ON p.id = cp.id
         WHERE cp.application_status = 'approved'
           AND cp.is_accepting_clients = 1
           AND cp.public_slug IS NOT NULL
         ORDER BY cp.created_at ASC
         LIMIT 100`,
      )
      .all<CoachRow>();
    coaches = (results ?? []).map((c) => {
      let specialties: string[] = [];
      try { specialties = JSON.parse(c.specialties); } catch { /* keep [] */ }
      const avatarKey = c.avatar_r2_key ?? c.profile_avatar_r2_key;
      return {
        slug:        c.public_slug,
        name:        c.display_name,
        bio:         (c.short_bio ?? c.bio ?? "").slice(0, 160),
        specialties: specialties.slice(0, 3),
        avatarUrl:   avatarKey ? r2Url(avatarKey) : null,
      };
    });
  } catch {
    // Build-time render / D1 blip — page still renders with the CTA bands.
  }

  const itemListJsonLd = coaches.length > 0 ? {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: coaches.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      url: `${SITE_URL}/c/${c.slug}`,
    })),
  } : null;

  return (
    <>
      {itemListJsonLd && <JsonLd data={itemListJsonLd} />}
      <PageHero
        eyebrow="Coach Directory"
        headline="Find a Financial Coach"
        subtitle="Real humans, vetted before listing, who can see your actual numbers (read-only, every access logged) and help you make the budget stick. Browse free — coaches set their own services and prices."
      />

      <section className="bg-brand-cream py-16 lg:py-24">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          {coaches.length === 0 ? (
            <div className="bg-white rounded-2xl shadow-sm p-10 text-center max-w-xl mx-auto">
              <p className="font-semibold text-brand-black mb-2">The directory is filling up</p>
              <p className="text-sm text-gray-500 leading-relaxed">
                Coaches are being reviewed and added. Check back soon — or if you&apos;re a
                coach,{" "}
                <Link href="/coaches/apply" className="font-semibold text-brand-green hover:text-brand-gold transition-colors">
                  apply to be listed
                </Link>
                .
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {coaches.map((c) => (
                <Link
                  key={c.slug}
                  href={`/c/${c.slug}`}
                  className="group bg-white rounded-2xl shadow-sm p-6 flex flex-col gap-3 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-center gap-3">
                    {c.avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={c.avatarUrl}
                        alt=""
                        className="w-12 h-12 rounded-full object-cover bg-brand-green-light"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-full bg-brand-green-light text-brand-green flex items-center justify-center font-bold">
                        {c.name.charAt(0)}
                      </div>
                    )}
                    <p className="font-bold text-brand-black group-hover:text-brand-green transition-colors">
                      {c.name}
                    </p>
                  </div>
                  {c.bio && (
                    <p className="text-sm text-gray-500 leading-relaxed flex-1">{c.bio}</p>
                  )}
                  {c.specialties.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {c.specialties.map((s) => (
                        <span key={s} className="text-xs font-semibold text-brand-green bg-brand-green-light px-2.5 py-1 rounded-full">
                          {s}
                        </span>
                      ))}
                    </div>
                  )}
                  <span className="text-sm font-semibold text-brand-green">View profile →</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ── CTA: coaches ── */}
      <section className="bg-gradient-evergreen-to-deep py-16 lg:py-20">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
          <p className="text-brand-gold font-semibold text-sm uppercase tracking-wider mb-3">
            For coaches
          </p>
          <h2 className="text-3xl lg:text-4xl font-bold text-white leading-tight mb-4">
            Get Listed — and Get Clients
          </h2>
          <p className="text-white/75 text-lg leading-relaxed mb-8">
            Compound for Coaches includes this directory, a public profile page, client
            dashboards, session tools, and flat-rate pricing with client seats included.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link
              href="/coaches/apply"
              className="inline-flex items-center justify-center bg-brand-gold text-brand-black font-bold px-8 py-4 rounded-2xl hover:bg-gold-light transition-colors text-sm"
            >
              Apply to Be Listed
            </Link>
            <Link
              href="/for-coaches"
              className="inline-flex items-center justify-center border-2 border-white text-white font-semibold px-8 py-4 rounded-2xl hover:bg-white hover:text-brand-green transition-colors text-sm"
            >
              See the Coach Platform
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
