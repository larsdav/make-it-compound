const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Large-screen orientation (2026-07-06). app.json's top-level
 * `"orientation": "portrait"` must stay (it drives the iOS Info.plist), but
 * on Android it generates `android:screenOrientation="portrait"` on
 * MainActivity — which Android 16 ignores on large screens anyway and the
 * Play Console flags under the large-screen policy. Rewrite it to
 * "unspecified" so tablets/foldables can rotate on EVERY Android version;
 * phones are locked to portrait at runtime instead (lib/orientation.ts,
 * mounted via useAdaptiveOrientation in app/_layout.tsx). Idempotent.
 * Native change — only takes effect on a rebuild.
 */
function setAdaptiveOrientation(androidManifest) {
  const app = androidManifest.manifest.application && androidManifest.manifest.application[0];
  if (!app) return androidManifest;
  for (const activity of app.activity || []) {
    if (activity.$ && activity.$['android:name'] === '.MainActivity') {
      activity.$['android:screenOrientation'] = 'unspecified';
    }
  }
  return androidManifest;
}

module.exports = function withAndroidAdaptiveOrientation(config) {
  return withAndroidManifest(config, (cfg) => {
    cfg.modResults = setAdaptiveOrientation(cfg.modResults);
    return cfg;
  });
};

// Exposed for unit tests (vitest feeds a fake manifest object).
module.exports.setAdaptiveOrientation = setAdaptiveOrientation;
