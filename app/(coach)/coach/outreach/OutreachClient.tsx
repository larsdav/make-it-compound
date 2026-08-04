"use client";

/**
 * Cohort picker → template draft → preview → send.
 *
 *   • Preview computes the cohort and renders a single AI-personalized
 *     sample so the coach can sanity-check tone.
 *   • Send is gated by a "Send to N clients" confirm button — the count
 *     comes from the most-recent preview so the coach isn't surprised.
 *   • Tooltips explain rate limits + AI personalization toggle.
 */

import { useState, useTransition, useId, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  previewCohort,
  sendBulkOutreach,
  type PreviewResult,
} from "./actions";
import type { CohortKey } from "@/lib/coach/cohorts";
import { BULK_SEND_MAX_RECIPIENTS, BULK_TEMPLATE_MAX_LENGTH } from "@/lib/coach/bulk-email";
import Input from "@/components/ui/Input";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface CohortOption {
  key:         CohortKey;
  label:       string;
  description: string;
}

interface Props {
  cohorts: CohortOption[];
}

const DEFAULT_TEMPLATE = `Just checking in — wanted to make sure you've got what you need from Compound this week. Let me know if anything's confusing or you'd like to talk through a specific category.

Reply or grab a slot on my calendar when you have a few minutes.`;

export default function OutreachClient({ cohorts }: Props) {
  const router = useRouter();
  const subjectId  = useId();
  const templateId = useId();

  const [cohort, setCohort] = useState<CohortKey>(cohorts[0]!.key);
  const [subject, setSubject] = useState("Quick check-in");
  const [template, setTemplate] = useState(DEFAULT_TEMPLATE);
  const [personalize, setPersonalize] = useState(true);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [pending, startTransition] = useTransition();
  const previewRef = useRef<HTMLElement | null>(null);

  function runPreview() {
    startTransition(async () => {
      try {
        const res = await previewCohort({ cohort, template, personalize });
        if (!res.ok) { toast.error(res.error); return; }
        setPreview(res);
        if (res.members.length === 0) {
          toast("Cohort is empty — nobody matches right now");
        } else {
          // Give React a tick to paint the preview, then scroll it into view.
          setTimeout(() => previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
        }
      } catch (err) {
        logClientError("coach.outreach_preview_failed", err, { module: "coach.outreach", cohort });
        toastActionError(err, "Couldn't build the preview. Check your connection and try again — nothing was sent.");
      }
    });
  }

  function runSend() {
    if (!preview) return;
    const n = Math.min(preview.members.length, BULK_SEND_MAX_RECIPIENTS);
    if (!confirm(
      `Send to ${n} client${n === 1 ? "" : "s"} in "${cohorts.find((c) => c.key === cohort)?.label}"?\n\n` +
      `You can only send one bulk message per day. Individual follow-ups still work via the per-client Nudge.`,
    )) return;
    startTransition(async () => {
      try {
        const res = await sendBulkOutreach({
          cohort, subject, template, personalize, confirm: true,
        });
        if (!res.ok) { toast.error(res.error); return; }
        toast.success(`Sent ${res.sent} of ${res.attempted}${res.failed > 0 ? ` (${res.failed} failed)` : ""}`);
        setPreview(null);
        router.refresh();
      } catch (err) {
        // Deliberately ambiguous copy: a throw can land either side of the send,
        // and the one-bulk-send-per-day limit makes "just try again" bad advice.
        logClientError("coach.bulk_outreach_failed", err, { module: "coach.outreach", cohort });
        toastActionError(err, "We lost the connection before confirming the send. Reload this page and check your outreach history before sending again.");
      }
    });
  }

  const cohortMeta = cohorts.find((c) => c.key === cohort)!;
  const showCap = (preview?.members.length ?? 0) > BULK_SEND_MAX_RECIPIENTS;

  return (
    <div className="space-y-6">
      {/* Cohort picker */}
      <Card className="p-5">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">1. Who to Message</h2>
        <div role="radiogroup" aria-label="Cohort" className="space-y-2">
          {cohorts.map((c) => (
            <label
              key={c.key}
              className={`flex items-start gap-3 p-3 rounded-xl cursor-pointer border transition-colors ${
                cohort === c.key
                  ? "border-brand-green bg-brand-green/5"
                  : "border-stone-200 dark:border-white/5 hover:border-stone-300"
              }`}
            >
              <input
                type="radio"
                name="cohort"
                value={c.key}
                checked={cohort === c.key}
                onChange={() => { setCohort(c.key); setPreview(null); }}
                className="mt-1 accent-brand-green"
              />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-brand-black dark:text-ink-50">{c.label}</p>
                <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{c.description}</p>
              </div>
            </label>
          ))}
        </div>
      </Card>

      {/* Template */}
      <Card className="p-5">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-3">2. Draft Your Message</h2>
        <div className="mb-3">
          <Input
            id={subjectId}
            label="Subject"
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={140}
          />
        </div>
        <label htmlFor={templateId} className="block">
          <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
            Template
            <span className="ml-1 text-gray-500 dark:text-ink-50/65" title="Use {{name}} as a placeholder for the client's first name">ⓘ</span>
          </span>
          <textarea
            id={templateId}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            rows={6}
            maxLength={BULK_TEMPLATE_MAX_LENGTH}
            className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">
            {template.length} / {BULK_TEMPLATE_MAX_LENGTH}
          </p>
        </label>
        <label
          className="flex items-start gap-2 mt-3 text-sm text-gray-600 dark:text-ink-50/80 cursor-pointer"
          title="When on, AI rewrites your draft per recipient using their cohort signal (e.g. 'haven't opened the app in 22 days')"
        >
          <input
            type="checkbox"
            checked={personalize}
            onChange={(e) => { setPersonalize(e.target.checked); setPreview(null); }}
            className="mt-1 accent-brand-green"
          />
          <span>
            <strong>AI-personalize per recipient.</strong>{" "}
            <span className="text-gray-500 dark:text-ink-50/65">
              Each client gets a version that references their context. Off = literal template with first-name substitution only.
            </span>
          </span>
        </label>
      </Card>

      {/* Preview */}
      <section ref={previewRef} className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">3. Preview</h2>
          <button
            type="button"
            onClick={runPreview}
            disabled={pending || !template.trim()}
            className="text-xs font-semibold text-brand-green hover:underline disabled:opacity-50 min-h-[32px] px-2"
          >
            {pending ? "Loading…" : preview ? "Refresh preview" : "Preview"}
          </button>
        </div>
        {!preview ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 italic">
            Click Preview to see your cohort + a sample personalized email.
          </p>
        ) : preview.members.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            <strong>0 recipients</strong> match &ldquo;{cohortMeta.label}&rdquo; right now.
          </p>
        ) : (
          <>
            <p className="text-sm text-gray-600 dark:text-ink-50/80 mb-3">
              <strong className="text-brand-black dark:text-ink-50">
                {Math.min(preview.members.length, BULK_SEND_MAX_RECIPIENTS)} recipient
                {Math.min(preview.members.length, BULK_SEND_MAX_RECIPIENTS) === 1 ? "" : "s"}
              </strong>
              {showCap && (
                <span className="ml-2 text-xs text-amber-600">
                  ({preview.members.length} match, capped at {BULK_SEND_MAX_RECIPIENTS}/send)
                </span>
              )}
            </p>
            <details className="text-xs mb-4">
              <summary className="cursor-pointer text-gray-500 dark:text-ink-50/65 hover:text-brand-green select-none">
                See full recipient list
              </summary>
              <ul className="mt-2 space-y-1 text-gray-500 dark:text-ink-50/65 max-h-32 overflow-y-auto">
                {preview.members.slice(0, BULK_SEND_MAX_RECIPIENTS).map((m) => (
                  <li key={m.clientId}>
                    <strong className="text-brand-black dark:text-ink-50">{m.fullName ?? "(no name)"}</strong>
                    {" — "}<span className="italic">{m.signal}</span>
                  </li>
                ))}
              </ul>
            </details>

            {preview.sample && (
              <div className="bg-stone-50 dark:bg-ink-750 rounded-xl p-4 border border-stone-200 dark:border-white/5">
                <p className="text-[10px] font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
                  Sample for {preview.members[0]?.fullName ?? "first recipient"}
                </p>
                <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">Subject: {subject}</p>
                <p className="text-sm text-gray-700 dark:text-ink-50 mt-3">{preview.sample.greeting},</p>
                <p className="text-sm text-gray-700 dark:text-ink-50 mt-2 whitespace-pre-wrap leading-relaxed">
                  {preview.sample.body}
                </p>
              </div>
            )}
          </>
        )}
      </section>

      {/* Send */}
      {preview && preview.members.length > 0 && (
        <Card className="p-5">
          <Button
            type="button"
            variant="primary"
            fullWidth
            onClick={runSend}
            loading={pending}
          >
            {pending
              ? "Sending…"
              : `Send to ${Math.min(preview.members.length, BULK_SEND_MAX_RECIPIENTS)} client${Math.min(preview.members.length, BULK_SEND_MAX_RECIPIENTS) === 1 ? "" : "s"} →`}
          </Button>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-2 text-center">
            One bulk send per day. Per-client nudges are unmetered and live on the dashboard.
          </p>
        </Card>
      )}
    </div>
  );
}
