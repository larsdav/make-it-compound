/**
 * Jest setup — global mocks for native modules that every test file would
 * otherwise need to mock individually. Per-test files can still override
 * any of these by calling jest.mock with a more specific factory.
 *
 * Variable-naming rule: jest.mock factories are hoisted above imports
 * and can only reference variables whose name begins with `mock` (case
 * insensitive). All factories here are self-contained.
 */

// AsyncStorage — required by queryClient.ts persister.
jest.mock("@react-native-async-storage/async-storage", () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// SecureStore — required by AppLockProvider + the supabase storage adapter.
jest.mock("expo-secure-store", () => {
  const store: Record<string, string> = {};
  return {
    getItemAsync:    jest.fn(async (k: string) => store[k] ?? null),
    setItemAsync:    jest.fn(async (k: string, v: string) => { store[k] = v; }),
    deleteItemAsync: jest.fn(async (k: string) => { delete store[k]; }),
  };
});

// @expo/vector-icons — the real icon set lazily loads a font via expo-font,
// which throws under the test renderer. Render a lightweight stand-in that
// surfaces the icon name as text so tests can still assert on it.
jest.mock("@expo/vector-icons", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require("react");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require("react-native");
  const makeIcon = () => {
    const Icon = ({ name, ...rest }: { name?: string }) =>
      React.createElement(Text, rest, name ?? null);
    Icon.displayName = "MockIcon";
    return Icon;
  };
  return new Proxy(
    {},
    { get: () => makeIcon() },
  );
});

// Sentry — wraps Sentry.wrap() to be a pass-through so the root layout
// boots without an SDK in test runs.
jest.mock("@sentry/react-native", () => ({
  init:              jest.fn(),
  wrap:              <T,>(component: T) => component,
  captureException:  jest.fn(),
  reactNavigationIntegration: jest.fn(() => ({})),
}));
