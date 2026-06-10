// https://docs.expo.dev/guides/using-eslint/
// Mobile has its own flat config because the root eslint.config.mjs ignores
// mobile/** (the root config is wired to the web app's Next.js plugin set).
// Run via `npm run lint` (= `expo lint`) from mobile/.
const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    ignores: [
      "dist/*",
      "ios/*",
      ".expo/*",
      "node_modules/*",
      "babel.config.js",
      "metro.config.cjs",
      "tailwind.config.js",
    ],
  },
]);
