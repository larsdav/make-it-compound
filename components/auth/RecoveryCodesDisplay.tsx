"use client";

import { useState } from "react";
import Checkbox from "@/components/ui/Checkbox";
import Button from "@/components/ui/Button";

/**
 * One-shot recovery code display.
 *
 * Codes are passed in as plaintext (server already persisted hashed
 * versions). User must explicitly acknowledge they've saved them before
 * `onAcknowledge` fires. Provides copy / download / print conveniences
 * because users WILL lose these if we don't make saving easy.
 */
export default function RecoveryCodesDisplay({
  codes,
  email,
  onAcknowledge,
  acknowledgeLabel = "I've saved my codes — continue",
}: {
  codes:             string[];
  email?:            string;
  onAcknowledge:     () => void;
  acknowledgeLabel?: string;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);

  const plaintext = formatCodesAsText(codes, email);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(plaintext);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be unavailable on insecure contexts — fall
      // back silently and let the user copy by hand.
    }
  }

  function handleDownload() {
    const blob = new Blob([plaintext], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "make-it-compound-recovery-codes.txt";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handlePrint() {
    const w = window.open("", "_blank", "width=480,height=640");
    if (!w) return;
    // Plain HTML — no app styling — so the printed page is monochrome
    // and copy-shop friendly.
    const safeEmail = (email ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]!));
    const safeCodes = codes.map((c) => c.replace(/[<>&]/g, "")).join("\n");
    w.document.write(`<!doctype html><html><head><title>Recovery codes</title>
      <style>body{font-family:Menlo,Consolas,monospace;padding:24px;max-width:480px}
      h1{font-size:18px;font-family:system-ui,sans-serif}
      p{font-family:system-ui,sans-serif;font-size:12px;color:#444}
      pre{font-size:16px;line-height:1.8}</style></head>
      <body><h1>Make It Compound — Recovery codes</h1>
      <p>For account: ${safeEmail}</p>
      <p>Each code works once. Store this sheet somewhere safe.</p>
      <pre>${safeCodes}</pre></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="text-xs font-bold text-brand-black uppercase tracking-widest mb-2">
          Recovery codes
        </p>
        <p className="text-sm text-gray-600 leading-relaxed mb-4">
          Save these somewhere safe — a password manager, a printed sheet in a
          drawer, anywhere you can find later. If you lose your authenticator
          app, each code lets you sign in <strong>once</strong>. They will not
          be shown again.
        </p>

        <div className="bg-stone-50 border border-stone-200 rounded-2xl p-5">
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 font-mono text-sm sm:text-base text-brand-black">
            {codes.map((code, i) => (
              <li key={i} className="select-all">
                <span className="text-gray-400 text-sm mr-2 select-none">{String(i + 1).padStart(2, "0")}.</span>
                {code}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleCopy}
          className="flex-1 min-w-[120px] px-4 py-3 rounded-xl border border-stone-200 text-sm font-semibold text-gray-700 hover:bg-stone-50 transition-colors"
        >
          {copied ? "Copied!" : "Copy to clipboard"}
        </button>
        <button
          type="button"
          onClick={handleDownload}
          className="flex-1 min-w-[120px] px-4 py-3 rounded-xl border border-stone-200 text-sm font-semibold text-gray-700 hover:bg-stone-50 transition-colors"
        >
          Download .txt
        </button>
        <button
          type="button"
          onClick={handlePrint}
          className="flex-1 min-w-[120px] px-4 py-3 rounded-xl border border-stone-200 text-sm font-semibold text-gray-700 hover:bg-stone-50 transition-colors"
        >
          Print
        </button>
      </div>

      <Checkbox
        checked={confirmed}
        onChange={(e) => setConfirmed(e.target.checked)}
        label="I've saved my recovery codes somewhere safe. I understand they won't be shown again."
      />

      <Button type="button" variant="primary" fullWidth disabled={!confirmed} onClick={onAcknowledge}>
        {acknowledgeLabel}
      </Button>
    </div>
  );
}

function formatCodesAsText(codes: string[], email?: string): string {
  const header =
    "Make It Compound — Recovery codes\n" +
    (email ? `For account: ${email}\n` : "") +
    "Each code works once. Store this somewhere safe.\n" +
    "Generated: " + new Date().toISOString() + "\n\n";
  const body = codes.map((c, i) => `${String(i + 1).padStart(2, "0")}.  ${c}`).join("\n");
  return header + body + "\n";
}
