"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { redeemRecoveryCodeAction } from "./actions";

export default function RecoveryForm({ next }: { next: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;

    setLoading(true);
    setError("");

    const result = await redeemRecoveryCodeAction({ code });
    if (!result.ok) {
      setError(result.error);
      setLoading(false);
      inputRef.current?.focus();
      return;
    }

    // Code consumed + old factor deleted. The next stop is enrollment —
    // hard-navigate so middleware picks up the new AAL state cleanly.
    window.location.href = `/auth/mfa/enroll?next=${encodeURIComponent(next)}`;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div>
        <label
          htmlFor="recovery"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          Recovery code
        </label>
        <input
          ref={inputRef}
          id="recovery"
          type="text"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="characters"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="XXXXX-XXXXX"
          disabled={loading}
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-300 text-lg tracking-[0.2em] text-center font-mono uppercase focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
        />
        <p className="text-xs text-slate-500 mt-2 leading-relaxed">
          Use one of the codes you saved when you set up two-factor
          authentication. Each code works only once.
        </p>
      </div>

      {error && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3" role="alert">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={loading || code.trim().length < 5}
        className="w-full bg-brand-green text-white font-bold py-3.5 px-6 rounded-xl hover:bg-emerald-800 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
      >
        {loading ? "Verifying…" : "Use recovery code →"}
      </button>

      <p className="text-xs text-slate-500 text-center leading-relaxed pt-2">
        Using a recovery code removes your old authenticator app. You&apos;ll be
        prompted to set up a new one immediately after.
      </p>

      <p className="text-xs text-center pt-1">
        <a href="/auth/mfa" className="text-slate-500 hover:text-brand-black transition-colors">
          ← Back to authenticator app
        </a>
      </p>
    </form>
  );
}
