const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const projectRoot = __dirname;
// npm-workspace monorepo: deps hoist to the repo root, and @compound/shared
// imports the repo-root schemas/api/responses.ts — Metro must watch the root.
const workspaceRoot = path.resolve(projectRoot, "..");

const config = getDefaultConfig(projectRoot);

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
