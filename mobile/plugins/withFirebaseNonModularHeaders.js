const { withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * React Native Firebase (RNFB) compiles its pods as Clang framework modules
 * under `useFrameworks: "static"`, but those modules #include non-modular
 * React-Core headers (RCTConvert.h, RCTBridgeModule.h, RCTEventEmitter.h).
 * The EAS build runs with `-Werror -Wnon-modular-include-in-framework-module`,
 * so those warnings fail the Xcode build.
 *
 * This plugin appends a build-setting override to the Podfile's existing
 * `post_install do |installer|` block so every Pods target allows the
 * non-modular includes. Idempotent — guarded by a marker comment.
 */
const MARKER = '# >>> withFirebaseNonModularHeaders';

const INJECT = `
    ${MARKER}
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        config.build_settings['CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES'] = 'YES'
      end
    end
    # <<< withFirebaseNonModularHeaders
`;

module.exports = function withFirebaseNonModularHeaders(config) {
  return withDangerousMod(config, [
    'ios',
    (cfg) => {
      const podfilePath = path.join(cfg.modRequest.platformProjectRoot, 'Podfile');
      let contents = fs.readFileSync(podfilePath, 'utf8');

      if (contents.includes(MARKER)) {
        return cfg;
      }

      const anchor = 'post_install do |installer|';
      const idx = contents.indexOf(anchor);
      if (idx === -1) {
        throw new Error(
          'withFirebaseNonModularHeaders: could not find `post_install do |installer|` in the Podfile.'
        );
      }

      const insertAt = idx + anchor.length;
      contents = contents.slice(0, insertAt) + INJECT + contents.slice(insertAt);
      fs.writeFileSync(podfilePath, contents);
      return cfg;
    },
  ]);
};
