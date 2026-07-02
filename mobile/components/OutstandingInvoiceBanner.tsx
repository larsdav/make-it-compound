import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { formatCurrency } from "@compound/shared";
import { api } from "../lib/api";
import { summarizeOutstandingInvoices } from "../lib/invoices";
import { queryKeys } from "../constants/queryKeys";
import { Button, Card } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * Mobile mirror of the web dashboard's OutstandingInvoiceBanner
 * (components/app/OutstandingInvoiceBanner.tsx): a prominent prompt when the
 * client has one or more OUTSTANDING coach invoices (status sent/overdue).
 * This is the discoverability surface — the notification/email deep-link to
 * settings → Subscription, which a client may never open, so an unpaid bill
 * also lands here on the first screen.
 *
 * NOT dismissible by design (unlike the coach nudge): an unpaid bill shouldn't
 * be hideable. It disappears the moment nothing is outstanding (the coach
 * marks it paid, or voids it).
 *
 * v1 track-only + store-safe: Compound never collects the money and the app
 * sells nothing — "Pay now" opens the COACH's own external pay link in the
 * browser (a bill for the coach's person-to-person service, not an in-app
 * purchase); "View" opens the read-only invoice list on the subscription
 * screen. Fail-quiet: renders nothing while loading, on error, or when
 * nothing is outstanding.
 */
export function OutstandingInvoiceBanner() {
  const router = useRouter();

  const invoicesQuery = useQuery({
    queryKey: queryKeys.myInvoices,
    queryFn: api.invoices.list,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  // A single invoice with a pay link → deep-link straight to the coach's own
  // link; otherwise send them to the subscription screen that lists them all.
  const summary = summarizeOutstandingInvoices(invoicesQuery.data?.invoices ?? []);
  if (!summary) return null;
  const { outstanding, anyOverdue, coachName, single, payLinkUrl, totalLabel } = summary;

  const viewInvoices = () => router.push("/(app)/settings/subscription");

  return (
    <View className="mb-2 px-4" accessibilityLabel="Coach invoice">
      <Card style={{ borderWidth: 1, borderColor: anyOverdue ? colors.danger : colors.primary }}>
        <View className="flex-row items-start gap-3">
          <Text className="text-2xl">🧾</Text>
          <View className="flex-1">
            <Text
              className="font-sans text-base font-bold"
              style={{ color: anyOverdue ? colors.danger : colors.foreground }}
            >
              {anyOverdue ? "You have an overdue invoice" : "You have an invoice to pay"}
            </Text>
            <Text className="mt-0.5 font-sans text-sm text-muted-foreground">
              {single
                ? `${formatCurrency(single.amountCents, { currency: single.currency })} from ${coachName}${single.memo ? ` — ${single.memo}` : ""}. You pay your coach directly.`
                : `${outstanding.length} invoices totalling ${totalLabel} from your coach. You pay your coach directly.`}
            </Text>
          </View>
        </View>
        <View className="mt-3 flex-row items-center gap-3">
          {payLinkUrl ? (
            <Button size="sm" onPress={() => void WebBrowser.openBrowserAsync(payLinkUrl)}>
              Pay now →
            </Button>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={payLinkUrl ? "View invoice details" : "View invoice"}
            onPress={viewInvoices}
            className="items-center justify-center px-2 active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">
              {payLinkUrl ? "View" : "View invoice"}
            </Text>
          </Pressable>
        </View>
      </Card>
    </View>
  );
}
