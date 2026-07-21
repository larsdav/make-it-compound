import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier } from "@/lib/billing/tier";
import UpgradeToPlus from "@/components/billing/UpgradeToPlus";
import { getHsaVaultSummary, listHsaReimbursables } from "@/lib/hsa/vault";
import HsaVaultClient from "./HsaVaultClient";

export const metadata: Metadata = {
  title: "HSA Vault",
  robots: { index: false, follow: false },
};

export default async function HsaVaultPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  // Compound Plus gate — the HSA vault is a Plus feature (mirrors
  // /app/taxes + /app/retirement). Render the paywall and skip the reads
  // for base tier.
  if (!(await isPlusTier(user.id, env))) {
    return (
      <div className="py-12">
        <UpgradeToPlus
          feature="HSA Vault"
          description="Track qualified medical expenses you paid out of pocket and reimburse yourself tax-free from your HSA, in any later year, with Compound Plus."
        />
      </div>
    );
  }

  const [summary, claims] = await Promise.all([
    getHsaVaultSummary(user.id, env),
    listHsaReimbursables(user.id, env, { limit: 200 }),
  ]);

  return (
    <HsaVaultClient
      summary={summary}
      claims={claims.map((c) => ({
        id:            c.id,
        transactionId: c.transaction_id,
        attachmentId:  c.attachment_id,
        amountCents:   c.amount_cents,
        serviceDate:   c.service_date,
        provider:      c.provider,
        status:        c.status,
        reimbursedAt:  c.reimbursed_at,
        notes:         c.notes,
      }))}
    />
  );
}
