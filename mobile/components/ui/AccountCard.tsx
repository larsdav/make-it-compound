import { Pressable, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { Card } from "./Card";
import { Button } from "./Button";
import { CurrencyDisplay } from "./CurrencyDisplay";
import { colors } from "../../constants/colors";

export type AccountHealth = "healthy" | "stale" | "reauth";

/** View-model from GET /api/mobile/dashboard `accounts[]` (or composed from
 *  GET /api/accounts + item status). */
export interface AccountView {
  id: string;
  name: string;
  mask: string | null;
  type: string;
  institutionName: string | null;
  currentBalanceCents: number;
  balanceUpdatedAt: string | null;
  plaidItemId: string | null;
  health: AccountHealth;
  /** Orthogonal to `health` — Plaid's historical backfill is still running
   *  behind the recent window that's already visible. Absent (not false) on
   *  manual accounts / older servers. */
  importingHistory?: boolean;
}

export interface AccountCardProps {
  account: AccountView;
  onReconnect?: () => void;
  /** When set, swiping left reveals a "Disconnect" action. */
  onDisconnect?: () => void;
  highlighted?: boolean;
}

const DOT_COLOR: Record<AccountHealth, string> = {
  healthy: colors.success,
  stale: colors.warning,
  reauth: colors.danger,
};

function accountTypeLabel(type: string): string {
  switch (type) {
    case "depository": return "Checking / Savings";
    case "credit":     return "Credit";
    case "loan":       return "Loan";
    case "investment": return "Investment";
    default:           return type.charAt(0).toUpperCase() + type.slice(1);
  }
}

function timeAgo(iso: string | null): string {
  if (!iso) return "never synced";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function DisconnectAction({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Disconnect"
      onPress={onPress}
      className="my-1 items-center justify-center rounded-2xl px-5"
      style={{ backgroundColor: colors.danger }}
    >
      <Text className="font-sans text-sm font-semibold text-white">Disconnect</Text>
    </Pressable>
  );
}

/** Connected-account row: institution, mask, balance, sync age, status dot.
 *  Red (reauth) accounts grow a "Reconnect needed" banner. */
export function AccountCard({ account, onReconnect, onDisconnect, highlighted = false }: AccountCardProps) {
  const a = account;

  const card = (
    <View className="my-1">
      <Card style={highlighted ? { borderWidth: 2, borderColor: colors.danger } : undefined}>
        <View className="flex-row items-center gap-3">
          <View
            className="items-center justify-center rounded-xl"
            style={{ width: 40, height: 40, backgroundColor: colors.muted }}
          >
            <Text className="text-lg">🏦</Text>
          </View>
          <View className="flex-1">
            <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
              {a.institutionName ?? a.name}
            </Text>
            <Text className="font-sans text-xs text-muted-foreground">
              {accountTypeLabel(a.type)}
              {a.mask ? ` ••${a.mask}` : ""} · {timeAgo(a.balanceUpdatedAt)}
            </Text>
          </View>
          <View className="items-end gap-1">
            <CurrencyDisplay amountCents={a.currentBalanceCents} />
            <View
              accessibilityLabel={`Connection ${a.health}`}
              style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: DOT_COLOR[a.health] }}
            />
          </View>
        </View>
        {a.health === "reauth" && onReconnect ? (
          <View
            className="mt-3 flex-row items-center justify-between rounded-xl px-3 py-2"
            style={{ backgroundColor: colors.dangerSurface }}
          >
            <Text className="flex-1 font-sans text-sm font-medium" style={{ color: colors.danger }}>
              Reconnect needed
            </Text>
            <Button variant="danger" size="sm" onPress={onReconnect}>
              Reconnect
            </Button>
          </View>
        ) : a.health !== "reauth" && a.importingHistory ? (
          <View className="mt-3 rounded-xl px-3 py-2" style={{ backgroundColor: colors.muted }}>
            <Text className="font-sans text-sm font-medium" style={{ color: colors.primary }}>
              Importing transaction history…
            </Text>
          </View>
        ) : null}
      </Card>
    </View>
  );

  if (!onDisconnect) return card;

  return (
    <ReanimatedSwipeable
      friction={2}
      rightThreshold={40}
      renderRightActions={() => <DisconnectAction onPress={onDisconnect} />}
      overshootRight={false}
    >
      {card}
    </ReanimatedSwipeable>
  );
}
