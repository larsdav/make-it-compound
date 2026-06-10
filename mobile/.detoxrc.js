/**
 * Detox E2E configuration — tests are deferred post-launch (see
 * docs/testing.md). This project uses Expo Continuous Native Generation:
 * run `npx expo prebuild` first so the ios/android native projects exist
 * before the build commands below can run. Detox itself is not yet a
 * devDependency — install `detox` + `e2e/jest.config.js` when authoring
 * the first test.
 */
module.exports = {
  testRunner: { args: { config: "e2e/jest.config.js" }, jest: { setupTimeout: 120000 } },
  apps: {
    "ios.debug": {
      type: "ios.app",
      binaryPath: "ios/build/Build/Products/Debug-iphonesimulator/Compound.app",
      build:
        "xcodebuild -workspace ios/Compound.xcworkspace -scheme Compound -configuration Debug -sdk iphonesimulator -derivedDataPath ios/build",
    },
    "android.debug": {
      type: "android.apk",
      binaryPath: "android/app/build/outputs/apk/debug/app-debug.apk",
      build: "cd android && ./gradlew assembleDebug assembleAndroidTest -DtestBuildType=debug",
    },
  },
  devices: {
    simulator: { type: "ios.simulator", device: { type: "iPhone 15 Pro" } },
    emulator: { type: "android.emulator", device: { id: "Pixel_6_API_34" } },
  },
  configurations: {
    "ios.sim.debug": { device: "simulator", app: "ios.debug" },
    "android.emu.debug": { device: "emulator", app: "android.debug" },
  },
};
