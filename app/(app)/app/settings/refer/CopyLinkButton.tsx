"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";

/** Copy-to-clipboard for the referral link, with a brief "Copied" confirm. */
export default function CopyLinkButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked — the visible input below stays selectable.
    }
  }

  return (
    <Button type="button" variant="primary" size="sm" onClick={copy}>
      {copied ? "Copied ✓" : "Copy link"}
    </Button>
  );
}
