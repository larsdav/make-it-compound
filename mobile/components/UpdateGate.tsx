import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Platform, Text, View } from "react-native";
import Constants from "expo-constants";
import * as WebBrowser from "expo-web-browser";
import type { MobileVersionResponse } from "@compound/shared";
import { api } from "../lib/api";
import { Screen } from "./layout/Screen";
import { Button } from "./ui/Button";

const CHECK_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Min-version kill switch + maintenance gate. Checks GET /api/mobile/version
 * (public, KV-backed — flips without a deploy) on launch and on foreground
 * (throttled to one check per 15 min). A `blocked` answer replaces the whole
 * app with an update screen; `maintenance` shows a temporary outage screen.
 *
 * FAIL-OPEN by design: a network error or non-2xx never blocks the app —
 * the gate only ever acts on an affirmative server answer, so a broken
 * endpoint can't brick every install.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const [verdict, setVerdict] = useState<MobileVersionResponse | null>(null);
  const lastCheckedAt = useRef(0);

  const check = useCallback(async () => {
    if (Date.now() - lastCheckedAt.current < CHECK_INTERVAL_MS) return;
    lastCheckedAt.current = Date.now();
    try {
      const platform = Platform.OS === "ios" ? "ios" : "android";
      const version = Constants.expoConfig?.version ?? "0.0.0";
      setVerdict(await api.mobile.version(platform, version));
    } catch {
      // Fail open — never block on a failed check.
    }
  }, []);

  useEffect(() => {
    void check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => sub.remove();
  }, [check]);

  if (verdict?.blocked) {
    return (
      <Screen>
        <View className="flex-1 justify-center px-6">
          <Text className="text-5xl">⬆️</Text>
          <Text className="mt-4 font-sans text-2xl font-bold text-foreground">
            Update required
          </Text>
          <Text className="mt-2 font-sans text-base text-muted-foreground">
            {verdict.message ??
              "This version of Compound is no longer supported. Update to keep your budget in sync."}
          </Text>
          <View className="mt-6">
            <Button onPress={() => void WebBrowser.openBrowserAsync(verdict.storeUrl)}>
              Update Compound
            </Button>
          </View>
        </View>
      </Screen>
    );
  }

  if (verdict?.maintenance) {
    return (
      <Screen>
        <View className="flex-1 justify-center px-6">
          <Text className="text-5xl">🛠️</Text>
          <Text className="mt-4 font-sans text-2xl font-bold text-foreground">
            Back in a moment
          </Text>
          <Text className="mt-2 font-sans text-base text-muted-foreground">
            {verdict.message ??
              "Compound is down for scheduled maintenance. Your data is safe — check back shortly."}
          </Text>
          <View className="mt-6">
            <Button
              variant="secondary"
              onPress={() => {
                lastCheckedAt.current = 0;
                void check();
              }}
            >
              Try again
            </Button>
          </View>
        </View>
      </Screen>
    );
  }

  return <>{children}</>;
}
