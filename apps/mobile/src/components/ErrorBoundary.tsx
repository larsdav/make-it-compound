/**
 * Top-level error boundary. Without this, a single screen throwing during
 * render takes down the whole app — a known awful experience on mobile.
 * Sentry receives the error if init succeeded.
 */

import { Component, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "./Button";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { captureException } from "@/observability/sentry";

interface State {
  hasError: boolean;
  message:  string | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { hasError: false, message: null };

  static getDerivedStateFromError(err: unknown): State {
    return {
      hasError: true,
      message:  err instanceof Error ? err.message : "Something went wrong.",
    };
  }

  override componentDidCatch(error: unknown, info: { componentStack: string }) {
    captureException(error, { componentStack: info.componentStack });
  }

  override render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <View style={styles.wrap} testID="error-boundary-screen">
        <Text style={[typography.h1, styles.title]}>Compound hit a snag</Text>
        <Text style={[typography.body, styles.body]}>
          We&apos;ve logged it and will fix the issue. Pull the app down to try again, or close
          and re-open.
        </Text>
        {__DEV__ && this.state.message ? (
          <Text style={[typography.mono, styles.detail]}>{this.state.message}</Text>
        ) : null}
        <View style={{ marginTop: 24, minWidth: 200 }}>
          <Button
            label="Try again"
            onPress={() => this.setState({ hasError: false, message: null })}
            testID="error-boundary-retry"
          />
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  wrap:   { flex: 1, justifyContent: "center", alignItems: "center", padding: 32, backgroundColor: colors.surface.background },
  title:  { color: colors.brand.green, textAlign: "center" },
  body:   { color: colors.text.secondary, textAlign: "center", marginTop: 12, lineHeight: 22, maxWidth: 320 },
  detail: {
    marginTop: 16, color: colors.text.muted, fontSize: 12,
    padding: 12, borderRadius: 8, backgroundColor: colors.surface.card, textAlign: "center",
  },
});
