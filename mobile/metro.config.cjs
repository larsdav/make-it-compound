const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

// ── Build-time required-env guard ────────────────────────────────────────────
// lib/supabase.ts reads EXPO_PUBLIC_SUPABASE_URL / _ANON_KEY at MODULE LOAD and
// throws if either is absent. That throw fires before Sentry initialises, so a
// release bundled without them aborts on launch with NO red box and NO Sentry
// event — the 2026-06-26 "build 45 crashes on open" incident, which shipped
// from a local Xcode archive that never had the EAS project env vars injected
// (see the unchecked "Set EAS project env vars" item in the root CLAUDE.md
// Mobile pre-launch checklist). Fail the bundle HERE instead, so a misconfigured
// release can't ship. Gated to production bundles (NODE_ENV === "production") so
// `expo start` is unaffected; EAS injects these in CI, local archives must
// export them first.
if (process.env.NODE_ENV === "production") {
  const REQUIRED = ["EXPO_PUBLIC_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_ANON_KEY", "EXPO_PUBLIC_TURNSTILE_SITE_KEY"];
  const missing = REQUIRED.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    throw new Error(
      `[metro] Refusing to bundle a production build missing required env: ${missing.join(", ")}.\n` +
        `  Build via \`eas build --profile production\` (injects EAS project env vars),\n` +
        `  or export these before archiving locally. Shipping without them aborts the app on launch.`,
    );
  }
}

const projectRoot = __dirname;
// npm-workspace monorepo: deps hoist to the repo root, and @compound/shared
// imports the repo-root schemas/api/responses.ts — Metro must watch the root.
const workspaceRoot = path.resolve(projectRoot, "..");

const config = getDefaultConfig(projectRoot);

// The nested node_modules/react-native/node_modules/@react-native/virtualized-lists
// (a peer of react-native's own devDependencies) has an unmet "react-native": "*"
// peer, which npm satisfies with a SECOND, newer nested react-native@0.86.0 copy
// right next to it. Nothing imports that nested react-native directly — SectionList
// only needs the nested virtualized-lists package itself, which correctly falls
// through to the top-level react-native@0.81.5 once the 0.86.0 copy is blocked —
// but Metro's codegen file-crawler scans all of node_modules regardless of
// reachability and chokes on the nested copy's newer *NativeComponent.js syntax
// (VirtualView's onModeChange event) that this project's older @react-native/codegen
// can't parse. Block only that nested react-native package, not its siblings.
config.resolver.blockList = [
  ...(Array.isArray(config.resolver.blockList) ? config.resolver.blockList : [config.resolver.blockList]),
  /node_modules\/react-native\/node_modules\/react-native\/.*/,
];

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];

// react-native-plaid-link-sdk must bundle from its TS source (src/index.ts —
// what its "react-native" field intends): Metro otherwise resolves the
// compiled dist/ output, whose *NativeComponent.js files fail the codegen
// babel check ("Could not find component config for native component").
const plaidSrcEntry = path.resolve(
  projectRoot,
  "node_modules/react-native-plaid-link-sdk/src/index.ts",
);
const baseResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "react-native-plaid-link-sdk") {
    return { type: "sourceFile", filePath: plaidSrcEntry };
  }
  return baseResolveRequest
    ? baseResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

module.exports = withNativeWind(config, { input: "./global.css" });
