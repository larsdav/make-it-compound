"use client";

/**
 * Coach-side card on /coach/settings — claim or release the public slug
 * that powers /c/<slug> landing pages.
 *
 *   • Inline validation mirrors lib/coach/slug.validateSlug so the user
 *     sees errors before submitting.
 *   • Copy-to-clipboard for the resolved URL.
 *   • Release with confirm to prevent fat-finger loss of a shared link.
 */

import { useState, useTransition, useId } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { claimSlug, releaseSlug } from "@/app/(coach)/coach/settings/slug.actions";
import { validateSlug, SLUG_MIN_LENGTH, SLUG_MAX_LENGTH } from "@/lib/coach/slug";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  initialSlug: string | null;
  siteUrl:     string;
}

export default function PublicSlugCard({ initialSlug, siteUrl }: Props) {
  const router = useRouter();
  const inputId = useId();
  const [slug, setSlug] = useState(initialSlug ?? "");
  const [activeSlug, setActiveSlug] = useState<string | null>(initialSlug);
  const [pending, startTransition] = useTransition();

  const validation = slug ? validateSlug(slug) : { ok: true };

  function copyLink() {
    if (!activeSlug) return;
    const url = `${siteUrl}/c/${activeSlug}`;
    navigator.clipboard.writeText(url).then(
      () => toast.success("Link copied"),
      () => toast.error("Copy failed — long-press to select"),
    );
  }

  function onClaim(e: React.FormEvent) {
    e.preventDefault();
    if (!validation.ok) return;
    startTransition(async () => {
      try {
        const res = await claimSlug(slug);
        if (!res.ok) {
          toast.error(res.error);
        } else {
          toast.success("Your link is live");
          setActiveSlug(res.slug ?? slug);
          router.refresh();
        }
      } catch (err) {
        // activeSlug is only advanced on success, so the card still shows the
        // real state — no rollback needed, just say the claim didn't land.
        logClientError("coach.slug_claim_failed", err, { module: "coach.public-slug" });
        toastActionError(err, "Couldn't claim that link. Check your connection and try again.");
      }
    });
  }

  function onRelease() {
    if (!confirm(`Remove your public link? Anyone who has /c/${activeSlug} bookmarked will get a 404.`)) return;
    startTransition(async () => {
      try {
        const res = await releaseSlug();
        if (!res.ok) {
          toast.error(res.error);
        } else {
          toast.success("Link released");
          setActiveSlug(null);
          setSlug("");
          router.refresh();
        }
      } catch (err) {
        logClientError("coach.slug_release_failed", err, { module: "coach.public-slug" });
        toastActionError(err, "Couldn't release the link. Check your connection and try again — your link is still live.");
      }
    });
  }

  return (
    <Card bordered className="p-6">
      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
        Public Page
      </h2>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
        Claim a short URL like <code className="font-mono text-brand-green dark:text-emerald-400">/c/your-name</code>{" "}
        — share it on social or in client outreach. New signups from this page connect
        with you automatically (no MIC-XXXXXX code to copy).
      </p>

      {activeSlug ? (
        <div className="mb-5">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1">
            Your live link
          </p>
          <div className="flex flex-col sm:flex-row items-stretch gap-2">
            <code className="flex-1 min-w-0 px-3 py-2.5 bg-stone-100 dark:bg-ink-750 rounded font-mono text-sm text-brand-green dark:text-emerald-400 break-all">
              {siteUrl.replace(/^https?:\/\//, "")}/c/{activeSlug}
            </code>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={copyLink}
              title="Copy to clipboard"
            >
              Copy
            </Button>
          </div>
        </div>
      ) : null}

      <form onSubmit={onClaim} className="space-y-3">
        <label htmlFor={inputId} className="block">
          <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
            {activeSlug ? "Change slug" : "Pick a slug"}
          </span>
          <input
            id={inputId}
            type="text"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            placeholder="your-name"
            minLength={SLUG_MIN_LENGTH}
            maxLength={SLUG_MAX_LENGTH}
            autoComplete="off"
            aria-describedby={`${inputId}-help`}
            aria-invalid={slug.length > 0 && !validation.ok}
            className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </label>
        <p id={`${inputId}-help`} className={`text-xs ${slug && !validation.ok ? "text-rose-600 dark:text-rose-400" : "text-gray-500 dark:text-ink-50/65"}`}>
          {slug && !validation.ok
            ? validation.error
            : `Lowercase letters, numbers, dashes. ${SLUG_MIN_LENGTH}-${SLUG_MAX_LENGTH} characters.`}
        </p>
        <div className="flex flex-wrap gap-2 justify-end">
          {activeSlug && (
            <Button
              type="button"
              variant="neutral"
              size="sm"
              onClick={onRelease}
              disabled={pending}
            >
              Remove
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={pending}
            disabled={!slug || !validation.ok || slug === activeSlug}
          >
            {pending ? "Saving…" : activeSlug ? "Update" : "Claim"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
