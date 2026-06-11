"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/auth/client";
import { markMfaVerifiedAction } from "./actions";
import { logClientError } from "@/lib/log-client";

export default function MfaVerifyForm({ next }: { next: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const digits = code.replace(/\s/g, "");
    if (digits.length !== 6) return;

    setLoading(true);
    setError("");

    try {
      const supabase = createClient();

      // Get the TOTP factor id
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const totp = factors?.totp?.[0];
      if (!totp) {
        setError("No authenticator app found. Please re-enroll.");
        setLoading(false);
        return;
      }

      // Create a challenge then immediately verify it
      const { data: challenge, error: challengeErr } = await supabase.auth.mfa.challenge({ factorId: totp.id });
      if (challengeErr || !challenge) {
        setError(challengeErr?.message ?? "Could not start MFA challenge.");
        setLoading(false);
        return;
      }

      const { error: verifyErr } = await supabase.auth.mfa.verify({
        factorId: totp.id,
        challengeId: challenge.id,
        code: digits,
      });

      if (verifyErr) {
        setError("Incorrect code. Please try again.");
        setCode("");
        setLoading(false);
        inputRef.current?.focus();
        return;
      }

      // Stamp the step-up cookie so sensitive actions can recognise that
      // MFA was just done. Non-fatal if this fails — Supabase already
      // promoted the session to AAL2 client-side.
      await markMfaVerifiedAction();
      router.replace(next);
    } catch (e) {
      // A challenge/verify/listFactors call threw (network drop, Supabase
      // 5xx) rather than returning an { error }. Without this the form hangs
      // on the spinner forever. Reset with a retry message.
      logClientError("auth.mfa_verify_failed", e, { module: "auth.mfa.verify" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setCode("");
      setLoading(false);
      inputRef.current?.focus();
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div>
        <label
          htmlFor="totp"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          6-digit code
        </label>
        <input
          ref={inputRef}
          id="totp"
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
            Verifying…
          </>
        ) : (
          "Verify →"
        )}
      </button>

      <p className="text-xs text-center text-gray-500 pt-2">
        <a
          href={`/auth/mfa/recovery?next=${encodeURIComponent(next)}`}
          className="hover:text-brand-black transition-colors underline"
        >
          Lost your device? Use a recovery code
        </a>
      </p>
    </form>
  );
}
