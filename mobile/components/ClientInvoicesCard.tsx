import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { formatCurrency, formatDate } from "@compound/shared";
import type { CoachInvoice } from "@compound/shared";
import { api } from "../lib/api";
import { isPayableInvoice } from "../lib/invoices";
import { queryKeys } from "../constants/queryKeys";
import { Badge, Button, Card } from "./ui";
import type { BadgeVariant } from "./ui/Badge";

const STATUS: Record<CoachInvoice["status"], { label: string; variant: BadgeVariant }> = {
  draft:    { label: "Draft",    variant: "default" },
  sent:     { label: "Due",      variant: "info" },
  paid:     { label: "Paid",     variant: "success" },
  overdue:  { label: "Overdue",  variant: "danger" },
  void:     { label: "Void",     variant: "default" },
  refunded: { label: "Refunded", variant: "warning" },
};

/**
 * Mobile mirror of the web billing screen's ClientInvoicesCard
 * (app/(app)/app/settings/billing/ClientInvoicesCard.tsx): the client's
 * READ-ONLY list of coach-issued invoices, folded into the subscription
 * settings screen (v1 has no dedicated invoices nav item — design decision 5).
 *
 * Store-safe: the Pay action opens the COACH's own external payment link in
 * the browser — Compound never processes the money, and once the client has
 * paid, the coach marks it paid (which is what flips the status here).
 * Fail-quiet: renders nothing while loading, on error, or with no invoices.
 */
export function ClientInvoicesCard() {
  const invoicesQuery = useQuery({
    queryKey: queryKeys.myInvoices,
    queryFn: api.invoices.list,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const invoices = invoicesQuery.data?.invoices ?? [];
  if (invoices.length === 0) return null;

  return (
    <Card style={{ marginTop: 12 }}>
      <Text className="font-sans text-base font-semibold text-foreground">Coach Invoices</Text>
      <Text className="mt-1 font-sans text-xs text-muted-foreground">
        Bills from your coach. Payment is collected by your coach directly — use
        the Pay link on each invoice. Once you&apos;ve paid, your coach marks it
        paid here.
      </Text>
      {invoices.map((inv, i) => {
        const s = STATUS[inv.status];
        const payable = isPayableInvoice(inv);
        return (
          <View
            key={inv.id}
            className={`flex-row items-center justify-between gap-3 py-3 ${i > 0 ? "border-t border-border" : "mt-2"}`}
          >
            <View className="flex-1">
              <Text className="font-sans text-sm font-medium text-foreground">
                {formatCurrency(inv.amountCents, { currency: inv.currency })}
                <Text className="font-normal text-muted-foreground">
                  {"  "}from {inv.coachName ?? "your coach"}
                </Text>
              </Text>
              {inv.memo ? (
                <Text className="mt-0.5 font-sans text-xs text-muted-foreground" numberOfLines={1}>
                  {inv.memo}
                </Text>
              ) : null}
              {inv.dueAt && payable ? (
                <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                  Due {formatDate(inv.dueAt)}
                </Text>
              ) : null}
            </View>
            <Badge label={s.label} variant={s.variant} />
            {payable && inv.payLinkUrl ? (
              <Button
                size="sm"
                onPress={() => void WebBrowser.openBrowserAsync(inv.payLinkUrl!)}
              >
                Pay →
              </Button>
            ) : null}
          </View>
        );
      })}
    </Card>
  );
}
