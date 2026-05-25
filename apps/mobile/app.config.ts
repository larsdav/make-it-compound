/**
 * Dynamic Expo config. Values that differ per environment (Supabase
 * project, API host, Sentry DSN) come from EXPO_PUBLIC_* env vars
 * injected by EAS Build per channel — see eas.json.
 *
 * Local dev: copy `.env.local.example` to `.env.local` (gitignored) and
 * run `npx expo start`. Expo automatically loads it.
 *
 * Why a .ts config instead of static app.json: this is the only way to
 * read env vars at config-resolution time. Without it, every channel
 * would ship with the same baked-in values.
 */

import type { ExpoConfig } from "expo/config";

const SUPABASE_URL      = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const API_BASE_URL      = process.env.EXPO_PUBLIC_API_BASE_URL      ?? "https://makeitcompound.com";
const SENTRY_DSN        = process.env.EXPO_PUBLIC_SENTRY_DSN;
const MAESTRO_BEARER    = process.env.EXPO_PUBLIC_MAESTRO_BEARER;

// Fail-loud at build time if a required value is missing. Better than a
// runtime crash on a user's device.
if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error(
    "[app.config] EXPO_PUBLIC_SUPABASE_URL + EXPO_PUBLIC_SUPABASE_ANON_KEY must be set " +
    "in EAS Build env (see eas.json) or in apps/mobile/.env.local for dev.",
  );
}

const config: ExpoConfig = {
  name:                  "Compound",
  slug:                  "compound",
  version:               "0.1.0",
  orientation:           "portrait",
  scheme:                "compound",
  userInterfaceStyle:    "automatic",
  newArchEnabled:        true,
  icon:                  "./assets/icon.png",
  jsEngine:              "hermes",
  // OTA updates — JS-only fixes ship via EAS Update without an App Store
  // resubmit. `runtimeVersion: appVersion` means we only push OTA to builds
  // running the same `version` field above; bumping native (binary) version
  // requires a fresh binary, which is what we want.
  runtimeVersion:        { policy: "appVersion" },
  updates: {
    url: "https://u.expo.dev/REPLACE_WITH_EAS_PROJECT_ID",
    fallbackToCacheTimeout: 0,
  },
  splash: {
    image:           "./assets/splash.png",
    resizeMode:      "contain",
    backgroundColor: "#085041",
  },
  ios: {
    bundleIdentifier: "com.makeitcompound.app",
    supportsTablet:   false,
    associatedDomains: [
      "applinks:makeitcompound.com",
      "applinks:www.makeitcompound.com",
    ],
    // Privacy manifest — Apple requires this as of May 2024 for App Store
    // submissions. Declares which "Required Reasons" APIs we use AND the
    // categories of user data we collect. Expo SDK 52 generates the
    // PrivacyInfo.xcprivacy file from this config at prebuild time.
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType:         "NSPrivacyCollectedDataTypeEmailAddress",
          NSPrivacyCollectedDataTypeLinked:   true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
        },
        {
          NSPrivacyCollectedDataType:         "NSPrivacyCollectedDataTypeOtherFinancialInfo",
          NSPrivacyCollectedDataTypeLinked:   true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
        },
        {
          NSPrivacyCollectedDataType:         "NSPrivacyCollectedDataTypeCrashData",
          NSPrivacyCollectedDataTypeLinked:   false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            "NSPrivacyCollectedDataTypePurposeAppFunctionality",
            "NSPrivacyCollectedDataTypePurposeAnalytics",
          ],
        },
        {
          NSPrivacyCollectedDataType:         "NSPrivacyCollectedDataTypePerformanceData",
          NSPrivacyCollectedDataTypeLinked:   false,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAnalytics"],
        },
      ],
      NSPrivacyAccessedAPITypes: [
        // UserDefaults — used by AsyncStorage + Supabase session persistence
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",     NSPrivacyAccessedAPITypeReasons: ["CA92.1"] },
        // File timestamp — expo-file-system, image cache
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",    NSPrivacyAccessedAPITypeReasons: ["C617.1"] },
        // Disk space — expo-image cache eviction
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace",        NSPrivacyAccessedAPITypeReasons: ["E174.1"] },
        // System boot time — Sentry crash event ordering
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategorySystemBootTime",   NSPrivacyAccessedAPITypeReasons: ["35F9.1"] },
      ],
    },
    infoPlist: {
      // Why we collect: scoped + truthful — App Store reviewers reject vague descriptions.
      NSCameraUsageDescription:           "Compound uses the camera only when you choose to scan a paper bank statement to upload.",
      NSFaceIDUsageDescription:           "Compound uses Face ID to lock the app when you switch away, so a borrowed phone can't see your finances.",
      NSPhotoLibraryUsageDescription:     "Compound uses your photo library only when you choose a profile picture.",
      NSPhotoLibraryAddUsageDescription:  "Compound writes to your photo library only when you tap \"Save image\" on an export.",
      // Required by App Store: declare that we do not collect IDFA.
      NSUserTrackingUsageDescription:     "Compound never tracks you across other apps. This prompt only appears if a future feature requests it.",
      // Required Reasons declarations land in ios/PrivacyInfo.xcprivacy
      // (Expo SDK 52 bundles a baseline; the file is copied during prebuild).
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: "com.makeitcompound.app",
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon.png",
      backgroundColor: "#085041",
    },
    permissions: [
      "USE_BIOMETRIC",
      "USE_FINGERPRINT",
      "POST_NOTIFICATIONS",
      "RECEIVE_BOOT_COMPLETED",
    ],
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          { scheme: "https", host: "makeitcompound.com" },
          { scheme: "https", host: "www.makeitcompound.com" },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    [
      "expo-local-authentication",
      {
        faceIDPermission: "Compound uses Face ID to lock the app when you switch away.",
      },
    ],
    [
      "expo-notifications",
      {
        icon:  "./assets/notification-icon.png",
        color: "#085041",
      },
    ],
    [
      "@sentry/react-native/expo",
      {
        // Source map upload happens via EAS Build hooks; tokens live in EAS Secrets.
        organization: "make-it-compound",
        project:      "mobile",
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    apiBaseUrl:     API_BASE_URL,
    supabaseUrl:    SUPABASE_URL,
    supabaseAnonKey: SUPABASE_ANON_KEY,
    sentryDsn:      SENTRY_DSN,
    // Maestro bearer is forwarded only when an explicit "isMaestro" build
    // signal is set (EAS preview channel sets `EXPO_PUBLIC_IS_MAESTRO=1`),
    // and is additionally gated at RUNTIME by an `__DEV__`-or-equivalent
    // check in src/auth/supabase.ts. Two independent gates keep an
    // accidental prod build from auto-signing-in as the demo user.
    ...(process.env.EXPO_PUBLIC_IS_MAESTRO === "1" && MAESTRO_BEARER
      ? { maestroBearer: MAESTRO_BEARER, isMaestroBuild: true }
      : {}),
  },
};

export default config;
