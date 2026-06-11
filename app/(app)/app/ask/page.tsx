import type { Metadata } from "next";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import AskClient from "./AskClient";

export const metadata: Metadata = { title: "Ask Compound" };

/**
 * /app/ask — AI Q&A over the user's own data (POST /api/ask; pipeline in
 * lib/ai/ask.ts). All rendering is client-side state — nothing persists.
 */
export default function AskPage() {
  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Insights"
        title="Ask Compound"
        description="Ask about your budget, spending, goals, or debts — answered from your own data, privately."
      />
      <AskClient />
    </PageShell>
  );
}
