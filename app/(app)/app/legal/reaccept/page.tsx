import { redirect } from "next/navigation";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getStaleLegalDocs, LEGAL_DOC_LABELS, type StoredLegalVersions } from "@/lib/legal/reaccept";
import ReacceptForm from "./ReacceptForm";
import Heading from "@/components/ui/Heading";

/**
 * Blocking interstitial shown when a user's accepted legal-document version is
 * superseded. The middleware redirects here; this page double-checks staleness
 * server-side (so a direct nav with nothing stale just bounces home) and
 * renders the re-acceptance form. Standalone layout — not the portal shell —
 * because the whole point is that the user can't proceed into the app first.
 */
export default async function ReacceptPage() {
  const user = await requireRequestUser();
  const env = await getEnvAsync();

  const stored = await env.DB_CORE
    .prepare("SELECT terms_version, privacy_version, coach_agreement_version FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<StoredLegalVersions>();

  const stale = getStaleLegalDocs(stored ?? { terms_version: null, privacy_version: null, coach_agreement_version: null });
  if (stale.length === 0) redirect("/app");

  const docLinks: Record<string, string> = {
    terms:          "/terms",
    privacy:        "/privacy",
    coachAgreement: "/terms#coach-agreement",
  };

  return (
    <div className="min-h-screen bg-brand-cream flex items-center justify-center px-4 py-12">
      <div className="max-w-lg w-full bg-white rounded-2xl shadow-sm p-8 lg:p-10">
        <Heading level={2} className="mb-2">We&apos;ve updated our terms</Heading>
        <p className="text-sm text-gray-600 leading-relaxed mb-6">
          We&apos;ve made changes to the following{" "}
          {stale.length === 1 ? "document" : "documents"}. Please review and
          accept the updated {stale.length === 1 ? "version" : "versions"} to
          keep using Compound.
        </p>

        <ul className="space-y-2 mb-6">
          {stale.map((key) => (
            <li key={key} className="flex items-center gap-2 text-sm">
              <span className="w-1.5 h-1.5 rounded-full bg-brand-green shrink-0" />
              <a
                href={docLinks[key]}
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-green hover:text-brand-gold transition-colors font-medium"
              >
                {LEGAL_DOC_LABELS[key]}
              </a>
            </li>
          ))}
        </ul>

        <ReacceptForm docLabels={stale.map((k) => LEGAL_DOC_LABELS[k])} />
      </div>
    </div>
  );
}
