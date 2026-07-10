import { Text, View } from "react-native";
import type { CoachClient } from "@compound/shared";
import { formatDate, parseApiDate } from "@compound/shared";
import { Card } from "./Card";
import { Badge, type BadgeVariant } from "./Badge";
import { ClientMethodSummary } from "./ClientMethodSummary";
import { colors } from "../../constants/colors";

export interface ClientCardProps {
  client: CoachClient;
  /** compact — coach dashboard list row; expanded — full client list row
   *  (adds plan-tier badge + connected-since line). */
  variant?: "compact" | "expanded";
  onPress?: () => void;
}

/** budgetHealth → status-dot color. Same enum the web ClientsTable renders. */
const HEALTH_COLOR: Record<CoachClient["budgetHealth"], string> = {
  on_track:        colors.success,
  over_budget:     colors.danger,
  needs_attention: colors.warning,
  no_data:         colors.border,
};

const PLAN_LABEL: Record<string, string> = {
  free_trial:  "Trial",
  monthly:     "Monthly",
  annual:      "Annual",
  legacy_free: "Free",
};

function daysAgo(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - parseApiDate(iso).getTime()) / 86_400_000));
}

function lastSessionLabel(lastSessionAt: string | null): string {
  if (!lastSessionAt) return "No sessions yet";
  const d = daysAgo(lastSessionAt);
  if (d === 0) return "Last session today";
  if (d === 1) return "Last session yesterday";
  return `Last session ${d} days ago`;
}

export function clientInitials(fullName: string | null): string {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return `${parts[0]![0] ?? ""}${parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : ""}`.toUpperCase();
}

interface StatusBadge {
  key: string;
  label: string;
  variant: BadgeVariant;
}

/** Highest-priority-first: reauth is the most actionable, household is the
 *  least. `compact` shows only badges[0]; `expanded` shows all of them. */
function statusBadges(client: CoachClient, needsReauth: boolean): StatusBadge[] {
  const badges: StatusBadge[] = [];
  if (needsReauth) badges.push({ key: "reauth", label: "Reauth Needed", variant: "danger" });
  if (client.methodChangedAt) badges.push({ key: "method", label: "Method Changed", variant: "warning" });
  if (client.subscriptionEndedAt) badges.push({ key: "sub", label: "Subscription Ended", variant: "default" });
  if (client.household?.hasPartner) badges.push({ key: "household", label: "Household", variant: "info" });
  return badges;
}

/** A connected client on the coach dashboard / client list.
 *  `compact` (dashboard "Needs attention" rows): name + health dot + at most
 *  ONE highest-priority status badge + last-session subline — no method
 *  summary, so rows stay scannable in a short list.
 *  `expanded` (full Clients tab roster): everything — all status badges,
 *  the method-aware budget rollup, plan tier, and connected-since date. */
export function ClientCard({ client, variant = "compact", onPress }: ClientCardProps) {
  const needsReauth = client.plaidStatus === "needs_reauth";
  const badges = statusBadges(client, needsReauth);
  const topBadge = badges[0];

  return (
    <Card onPress={onPress} style={{ marginBottom: 10 }}>
      <View className="flex-row items-center gap-3">
        {/* Initials avatar */}
        <View
          className="items-center justify-center rounded-full"
          style={{ width: 44, height: 44, backgroundColor: colors.primary }}
        >
          <Text className="font-sans text-base font-semibold text-white">
            {clientInitials(client.fullName)}
          </Text>
        </View>

        <View className="flex-1">
          <View className="flex-row items-center gap-2">
            <View
              accessibilityLabel={`Budget health: ${client.budgetHealth.replace(/_/g, " ")}`}
              className="rounded-full"
              style={{ width: 10, height: 10, backgroundColor: HEALTH_COLOR[client.budgetHealth] }}
            />
            <Text
              className="flex-1 font-sans text-base font-semibold text-foreground"
              numberOfLines={1}
            >
              {client.fullName ?? "Client"}
            </Text>
            {variant === "expanded"
              ? badges.map((b) => <Badge key={b.key} label={b.label} variant={b.variant} />)
              : topBadge
                ? <Badge label={topBadge.label} variant={topBadge.variant} />
                : null}
          </View>
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
            {lastSessionLabel(client.lastSessionAt)}
          </Text>
          {variant === "expanded" ? (
            <>
              {/* Method-aware budget rollup — absent on pre-deploy servers. */}
              {client.budgetSummary ? <ClientMethodSummary summary={client.budgetSummary} /> : null}
              <View className="mt-1.5 flex-row items-center gap-2">
                {client.planTier ? (
                  <Badge label={PLAN_LABEL[client.planTier] ?? client.planTier} variant="info" />
                ) : null}
                <Text className="font-sans text-xs text-muted-foreground">
                  Connected since {formatDate(client.connectedAt)}
                </Text>
              </View>
            </>
          ) : null}
        </View>

        <Text className="font-sans text-lg text-muted-foreground">›</Text>
      </View>
    </Card>
  );
}
