import type { Metadata } from "next";
import { redirect } from "next/navigation";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier } from "@/lib/billing/tier";
import UpgradeToPlus from "@/components/billing/UpgradeToPlus";
import AskClient from "./AskClient";

export const metadata: Metadata = { title: "Ask Compound" };

/**
 * /app/ask — AI Q&A over the user's own data (POST /api/ask; pipeline in
 * lib/ai/ask.ts). All rendering is client-side state — nothing persists.
 * Compound Plus feature — base users see the upgrade wall (the /api/ask route
 * also enforces with a 402, so the gate isn't client-trustable).
 */
export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();
  const plus = await isPlusTier(user.id, env);
  // Omnibox handoff (2026-07-14): /app/ask?q=… prefills the draft — the user
  // still presses send (no surprise model call from a navigation).
  const { q } = await searchParams;
  const initialDraft = (q ?? "").slice(0, 500);

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Insights"
        title="Ask Compound"
        description="Ask about your budget, spending, goals, or debts — answered from your own data, privately."
      />
      {plus ? (
        <AskClient initialDraft={initialDraft} />
      ) : (
        <UpgradeToPlus
          feature="Ask Compound"
          description="Ask anything about your money and get answers from your own data with Compound Plus."
        />
      )}
    </PageShell>
  );
}
