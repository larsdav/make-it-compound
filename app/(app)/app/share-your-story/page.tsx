import type { Metadata } from "next";
import Link from "next/link";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import Heading from "@/components/ui/Heading";
import Card from "@/components/ui/Card";
import ShareStoryForm from "./ShareStoryForm";

export const metadata: Metadata = {
  title: "Share Your Story",
  robots: { index: false, follow: false },
};

/**
 * /app/share-your-story — testimonial collection (growth WS-11). Reached from
 * the Win-of-the-Week email's "share your story" link. Approved stories render
 * on the marketing homepage after admin review (/admin/testimonials).
 */
export default async function ShareYourStoryPage() {
  const user = await requireRequestUser();
  const env  = await getEnvAsync();

  const [profile, existing] = await Promise.all([
    env.DB_CORE
      .prepare(`SELECT full_name FROM profiles WHERE id = ? LIMIT 1`)
      .bind(user.id)
      .first<{ full_name: string | null }>(),
    env.DB_CORE
      .prepare(`SELECT quote, display_name, context_label, status FROM testimonials WHERE user_id = ? LIMIT 1`)
      .bind(user.id)
      .first<{ quote: string; display_name: string; context_label: string | null; status: "pending" | "approved" | "rejected" }>(),
  ]);

  // Suggest a privacy-friendly "Sarah K." from the profile name.
  const parts = (profile?.full_name ?? "").trim().split(/\s+/).filter(Boolean);
  const suggestedName =
    parts.length >= 2 ? `${parts[0]} ${parts[parts.length - 1]![0]}.` : (parts[0] ?? "");

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <Link
        href="/app"
        className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
      >
        ← Back to dashboard
      </Link>

      <div>
        <Heading level={1}>Share Your Story</Heading>
        <p className="mt-2 text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Wins like yours are why we built Compound. Tell us what changed — a few
          honest sentences beat a polished paragraph. With your OK, we may feature it
          on our homepage to show others what&apos;s possible.
        </p>
      </div>

      <Card bordered className="p-6">
        {existing?.status === "approved" ? (
          <div role="status">
            <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">
              Your story is live 🎉
            </p>
            <p className="text-sm text-gray-600 dark:text-ink-50/70 leading-relaxed mb-4">
              &ldquo;{existing.quote}&rdquo;
            </p>
            <p className="text-xs text-gray-500 dark:text-ink-50/60 leading-relaxed">
              Published as {existing.display_name}. Want it changed or removed? Email{" "}
              <a href="mailto:hello@makeitcompound.com" className="underline hover:text-brand-green">
                hello@makeitcompound.com
              </a>{" "}
              and we&apos;ll take care of it.
            </p>
          </div>
        ) : (
          <ShareStoryForm
            initial={{
              quote:        existing?.quote ?? "",
              displayName:  existing?.display_name ?? suggestedName,
              contextLabel: existing?.context_label ?? "",
              status:       existing?.status ?? null,
            }}
          />
        )}
      </Card>
    </div>
  );
}
