module.exports = function (api) {
  api.cache(true);
  return {
    // babel-preset-expo (SDK 54) already wires the reanimated/worklets plugin —
    // adding react-native-reanimated/plugin manually double-registers it.
    presets: [
      ["babel-preset-expo", { jsxImportSource: "nativewind" }],
      "nativewind/babel",
    ],
  };
};
