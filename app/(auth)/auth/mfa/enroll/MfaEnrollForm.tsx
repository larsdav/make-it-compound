"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/auth/client";
import RecoveryCodesDisplay from "@/components/auth/RecoveryCodesDisplay";
import { Skeleton } from "@/components/ui/skeleton";
import { issueRecoveryCodesAction } from "./actions";
import { logClientError } from "@/lib/log-client";

const MODULE = "auth.mfa.enroll-form";

export default function MfaEnrollForm({ next }: { next: string }) {
  const router = useRouter();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [enrolling, setEnrolling] = useState(true);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Kick off (or retry) enrollment. Wrapped in try/catch because a thrown
  // listFactors/enroll (network drop, Supabase 5xx, an exception rather than
  // an `{ error }` return) would otherwise leave `enrolling` true forever and
  // the user staring at a spinner with no way out. On any failure we stop the
  // spinner and surface a retry. Memoised so the "Try again" button and the
  // watchdog can re-invoke the exact same path.
  const startEnroll = useCallback(async () => {
    try {
      const supabase = createClient();

      const { data: existing, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) throw listErr;
      // NOTE: `data.totp` contains ONLY verified factors (auth-js filters by
      // status === "verified"). Unverified leftovers from a previous incomplete
      // enrollment live only in `data.all`. We must scan `all` — otherwise the
      // cleanup below misses those leftovers and the next enroll() collides on
      // the default empty friendly name ("A factor with the friendly name ""
      // for this user already exists").
      const totpFactors = (existing?.all ?? []).filter(f => f.factor_type === "totp");

      // If a verified factor already exists the user should be at /auth/mfa, not here.
      // This can happen if the server-side redirect missed it (e.g. race condition).
      const hasVerified = totpFactors.some(f => f.status === "verified");
      if (hasVerified) {
        router.replace(`/auth/mfa?next=${encodeURIComponent(next)}`);
        return;
      }

      // Clean up any leftover unverified factors from previous incomplete enrollments.
      // Only unverified factors can be removed at AAL1 — verified ones require AAL2.
      for (const f of totpFactors.filter(f => f.status === "unverified")) {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }

      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", issuer: "Make It Compound" });
      if (error || !data) {
        setError(error?.message ?? "Could not start enrollment.");
        setEnrolling(false);
        return;
      }

      setFactorId(data.id);
      setQrCode(data.totp.qr_code);
      setSecret(data.totp.secret);
      setEnrolling(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    } catch (e) {
      logClientError("auth.mfa_enroll_start_failed", e, { module: MODULE });
      setError("Couldn't start setup — check your connection and try again.");
      setEnrolling(false);
    }
  }, [next, router]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- startEnroll is async; all setState calls happen after awaits, not synchronously
  useEffect(() => { void startEnroll(); }, [startEnroll]);

  // Watchdog: if we're still spinning after 12s with nothing to show, treat it
  // as a stall and flip to the retry UI rather than hanging indefinitely. The
  // cleanup clears the timer the moment `enrolling` flips false (success or
  // handled error), so this only fires on a genuine hang.
  useEffect(() => {
    if (!enrolling) return;
    const t = setTimeout(() => {
      setEnrolling(false);
      setError(prev => prev || "Setup is taking longer than expected. Please try again.");
    }, 12_000);
    return () => clearTimeout(t);
  }, [enrolling]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const digits = code.replace(/\s/g, "");
    if (digits.length !== 6 || !factorId) return;

    setLoading(true);
    setError("");

    try {
      const supabase = createClient();

      const { data: challenge, error: challengeErr } = await supabase.auth.mfa.challenge({ factorId });
      if (challengeErr || !challenge) {
        setError(challengeErr?.message ?? "Could not create challenge.");
        setLoading(false);
        return;
      }

      const { error: verifyErr } = await supabase.auth.mfa.verify({
        factorId,
        challengeId: challenge.id,
        code: digits,
      });

      if (verifyErr) {
        setError("Incorrect code — double-check your app's time sync and try again.");
        setCode("");
        setLoading(false);
        inputRef.current?.focus();
        return;
      }

      // Enrollment verified — session is now AAL2. Issue recovery codes
      // before navigating away so the user MUST see + acknowledge them.
      const issued = await issueRecoveryCodesAction();
      if (!issued.ok) {
        // Don't block the user from finishing enrollment if codes fail to
        // issue — they can regenerate from settings. Log + continue.
        logClientError("auth.mfa_recovery_codes_issue_failed", issued.error, { module: MODULE });
        router.replace(next);
        return;
      }

      setRecoveryCodes(issued.codes);
      setLoading(false);
    } catch (e) {
      // A challenge/verify/issue call threw (network drop, Supabase 5xx)
      // rather than returning an { error }. Mirror startEnroll's handling so
      // the form doesn't hang on the spinner forever.
      logClientError("auth.mfa_enroll_confirm_failed", e, { module: MODULE });
      setError("Couldn't reach the server. Check your connection and try again.");
      setCode("");
      setLoading(false);
      inputRef.current?.focus();
    }
  }

  if (recoveryCodes) {
    return (
      <RecoveryCodesDisplay
        codes={recoveryCodes}
        onAcknowledge={() => router.replace(next)}
        acknowledgeLabel="Continue →"
      />
    );
  }

  if (enrolling) {
    // Wireframe of the enroll form below (step heading + intro lines, the
    // 180px QR tile, code-input block) so the layout fills in rather than
    // swapping a spinner for content.
    return (
      <div role="status" aria-busy="true" aria-label="Preparing two-factor setup" className="space-y-6">
        <div>
          <Skeleton className="h-3 w-64 mb-3" rounded="sm" />
          <Skeleton className="h-4 w-full mb-1.5" rounded="sm" tone="subtle" />
          <Skeleton className="h-4 w-3/4 mb-4" rounded="sm" tone="subtle" />
          <div className="flex flex-col items-center gap-4">
            <div className="bg-white p-3 rounded-2xl border border-stone-200 shadow-sm inline-block">
              <Skeleton className="w-[180px] h-[180px]" tone="subtle" />
            </div>
            <Skeleton className="h-3 w-48" rounded="sm" tone="subtle" />
          </div>
        </div>
        <div>
          <Skeleton className="h-3 w-56 mb-3" rounded="sm" />
          <Skeleton className="h-12 w-full rounded-xl" tone="subtle" />
        </div>
        <Skeleton className="h-12 w-full rounded-xl bg-brand-green/20" tone="none" />
      </div>
    );
  }

  if (error && !factorId) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
          {error}
        </p>
        <button
          type="button"
          onClick={() => { setError(""); setEnrolling(true); void startEnroll(); }}
          className="w-full bg-brand-green dark:bg-pine-deep text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Step 1 — Scan QR */}
      <div>
        <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-3">
          Step 1 — Scan with your authenticator app
        </p>
        <p className="text-sm text-gray-500 mb-4">
          Open Google Authenticator, Authy, 1Password, or any TOTP app and scan the QR code below.
        </p>

        {qrCode && (
          <div className="flex flex-col items-center gap-4">
            <div className="bg-white p-3 rounded-2xl border border-stone-200 shadow-sm inline-block">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrCode}
                alt="TOTP QR code — scan with your authenticator app"
                width={180}
                height={180}
              />
            </div>

            <button
              type="button"
              onClick={() => setShowSecret(v => !v)}
              className="text-xs text-brand-green font-semibold hover:text-brand-gold transition-colors"
            >
              {showSecret ? "Hide" : "Can't scan? Enter the code manually"}
            </button>

            {showSecret && secret && (
              <div className="w-full bg-stone-50 border border-stone-200 rounded-xl p-4">
                <p className="text-xs text-gray-500 mb-1">Manual entry key:</p>
                <p className="font-mono text-sm text-brand-black break-all select-all">{secret}</p>
                <p className="text-xs text-gray-400 mt-2">
                  In your app, choose &ldquo;Enter setup key&rdquo; and paste this value. Set type to &ldquo;Time-based&rdquo;.
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Step 2 — Confirm code */}
      <div>
        <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-3">
          Step 2 — Enter the 6-digit code to confirm
        </p>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={e => setCode(e.target.value.replace(/\D/g, ""))}
          placeholder="000000"
          disabled={loading}
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-gray-300 text-2xl tracking-[0.5em] text-center font-mono focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
        />
      </div>

      {error && (
        <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={loading || code.length < 6}
        className="w-full bg-brand-green dark:bg-pine-deep text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
      >
        {loading ? (
          <>
            <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
            </svg>
            Confirming…
          </>
        ) : (
          "Enable two-factor authentication →"
        )}
      </button>
    </form>
  );
}
