const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * expo-notifications AND @react-native-firebase/messaging each inject the
 * `com.google.firebase.messaging.default_notification_color` (and `_icon`)
 * <meta-data> into the merged AndroidManifest — expo-notifications with the
 * brand color (@color/notification_icon_color), RN Firebase with @color/white.
 * The manifest merger fails on the conflicting values:
 *   "Attribute meta-data#...default_notification_color@resource is also
 *    present at [:react-native-firebase_messaging] ... Suggestion: add
 *    tools:replace='android:resource'".
 *
 * We keep expo-notifications' values (the brand color/icon the app ships) and
 * tell the merger the app manifest wins by stamping `tools:replace` on those
 * meta-data nodes. Idempotent. Native change — only takes effect on a rebuild.
 */
const FIREBASE_META = [
  'com.google.firebase.messaging.default_notification_color',
  'com.google.firebase.messaging.default_notification_icon',
];

module.exports = function withFirebaseNotificationMetadataFix(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    // Ensure the tools namespace is declared on <manifest>.
    manifest.$ = manifest.$ || {};
    manifest.$['xmlns:tools'] = manifest.$['xmlns:tools'] || 'http://schemas.android.com/tools';

    const app = manifest.application && manifest.application[0];
    if (!app) return cfg;
    const metas = app['meta-data'] || [];
    for (const m of metas) {
      const name = m.$ && m.$['android:name'];
      if (FIREBASE_META.includes(name)) {
        const existing = m.$['tools:replace'];
        m.$['tools:replace'] = existing && !existing.includes('android:resource')
          ? `${existing},android:resource`
          : 'android:resource';
      }
    }
    return cfg;
  });
};
