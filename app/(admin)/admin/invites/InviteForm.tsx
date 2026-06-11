"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { validateEmail, validateHouseholdSize } from "@/lib/form-validation";
import { logClientError } from "@/lib/log-client";
import { fetchJson } from "@/lib/fetch-json";

type Status = "idle" | "loading" | "success" | "error";

type FieldErrors = { email: string | null; household_size: string | null };

const inputCls =
  "w-full px-4 py-2.5 rounded-xl border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60";
const inputErrCls =
  "w-full px-4 py-2.5 rounded-xl border border-rose-400 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/50 text-sm focus:outline-none focus:ring-2 focus:ring-rose-400 focus:border-transparent disabled:opacity-60";
const errCls = "text-xs text-rose-600 mt-1";

export default function InviteForm() {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [result, setResult] = useState<{ inviteUrl: string; emailSent: boolean } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({ email: null, household_size: null });

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const get = (name: string) =>
      (form.elements.namedItem(name) as HTMLInputElement).value.trim();

    const email          = get("email");
    const first_name     = get("first_name");
    const last_name      = get("last_name");
    const household_size = get("household_size");

    const errors: FieldErrors = {
      email: validateEmail(email),
      household_size: validateHouseholdSize(household_size),
    };
    setFieldErrors(errors);
    if (errors.email || errors.household_size) return;

    setStatus("loading");
    setErrorMsg("");
    setResult(null);

    // Creating an invite is NOT idempotent (re-POST = duplicate invite/email),
    // so no retry — but a timeout still bounds a stalled request so the form
    // can't hang on "Creating…" forever.
    let result: Awaited<ReturnType<typeof fetchJson<{ error?: string; inviteUrl?: string; emailSent?: boolean }>>>;
    try {
      result = await fetchJson("/api/admin/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, first_name, last_name, household_size }),
      });
    } catch (e) {
      // fetch rejected / timed out — dropped connection or a stalled server.
      logClientError("admin.invite_create_failed", e, { module: "admin.invites" });
      setErrorMsg("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
      return;
    }
    const data = result.data ?? {};

    if (!result.ok) {
      setErrorMsg(data.error ?? "Couldn't create invite.");
      setStatus("error");
      return;
    }

    setResult({ inviteUrl: data.inviteUrl ?? "", emailSent: data.emailSent ?? false });
    setStatus("success");
    form.reset();
    setFieldErrors({ email: null, household_size: null });
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate aria-label="Invite new client">
      {/* Name row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="invite-first-name" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1.5">
            First name
          </label>
          <input
            id="invite-first-name"
            name="first_name"
            type="text"
            placeholder="Jane"
            autoComplete="off"
            maxLength={50}
            disabled={status === "loading"}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="invite-last-name" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1.5">
            Last name
          </label>
          <input
            id="invite-last-name"
            name="last_name"
            type="text"
            placeholder="Smith"
            autoComplete="off"
            maxLength={50}
            disabled={status === "loading"}
            className={inputCls}
          />
        </div>
      </div>

      {/* Email + household row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2">
          <label htmlFor="invite-email" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1.5">
            Email <span className="text-rose-500" aria-hidden="true">*</span>
          </label>
          <input
            id="invite-email"
            name="email"
            type="email"
            placeholder="jane@example.com"
            autoComplete="off"
            disabled={status === "loading"}
            aria-required="true"
            aria-describedby={fieldErrors.email ? "invite-email-err" : undefined}
            aria-invalid={!!fieldErrors.email}
            onChange={() => setFieldErrors(f => ({ ...f, email: null }))}
            className={fieldErrors.email ? inputErrCls : inputCls}
          />
          {fieldErrors.email && <p id="invite-email-err" className={errCls} role="alert">{fieldErrors.email}</p>}
        </div>
        <div>
          <label htmlFor="invite-household" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 mb-1.5">
            Household size
          </label>
          <input
            id="invite-household"
            name="household_size"
            type="number"
            min={1}
            max={20}
            step={1}
            placeholder="e.g. 4"
            disabled={status === "loading"}
            aria-describedby={fieldErrors.household_size ? "invite-household-err" : undefined}
            aria-invalid={!!fieldErrors.household_size}
            onChange={() => setFieldErrors(f => ({ ...f, household_size: null }))}
            className={fieldErrors.household_size ? inputErrCls : inputCls}
          />
          {fieldErrors.household_size && <p id="invite-household-err" className={errCls} role="alert">{fieldErrors.household_size}</p>}
        </div>
      </div>

      {/* Submit */}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={status === "loading"}
          aria-disabled={status === "loading"}
          className="bg-brand-green dark:bg-pine-deep text-white font-bold px-7 py-2.5 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm disabled:opacity-50"
        >
          {status === "loading" ? "Creating…" : "Create invite"}
        </button>
      </div>

      {/* Feedback */}
      {status === "error" && errorMsg && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3" role="alert">
          {errorMsg}
        </p>
      )}
      {status === "success" && result && (
        <div className="bg-brand-green-light border border-brand-green/20 rounded-xl px-4 py-3 text-sm" role="status" aria-live="polite">
          {result.emailSent ? (
            <p className="font-semibold text-brand-black dark:text-ink-50">
              ✓ Invite email sent successfully.
            </p>
          ) : (
            <>
              <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">
                Invite created — share this link with the client:
              </p>
              <code className="break-all text-brand-green text-xs">{result.inviteUrl}</code>
            </>
          )}
        </div>
      )}
    </form>
  );
}
