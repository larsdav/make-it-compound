/**
 * Config-plugin manifest transform — MainActivity's portrait lock (generated
 * from app.json's top-level `orientation`, which must stay for iOS) is
 * rewritten to "unspecified" so Android tablets/foldables can rotate on every
 * OS version; the phone portrait lock moves to runtime (lib/orientation.ts).
 * The plugin file is CJS (Expo loads it with require), so pull the exported
 * transform in via createRequire rather than an ESM import.
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { setAdaptiveOrientation } = require("../../plugins/withAndroidAdaptiveOrientation.js");

/** Minimal shape of the parsed AndroidManifest Expo hands to mods. */
function fakeManifest() {
  return {
    manifest: {
      application: [
        {
          activity: [
            {
              $: {
                "android:name": ".MainActivity",
                "android:screenOrientation": "portrait",
                "android:launchMode": "singleTask",
              },
            },
            {
              $: {
                "android:name": "com.plaid.internal.link.LinkActivity",
                "android:screenOrientation": "portrait",
              },
            },
          ],
        },
      ],
    },
  };
}

describe("setAdaptiveOrientation", () => {
  it("rewrites MainActivity's screenOrientation to unspecified", () => {
    const result = setAdaptiveOrientation(fakeManifest());
    const main = result.manifest.application[0].activity[0];
    expect(main.$["android:screenOrientation"]).toBe("unspecified");
    // Other attributes untouched.
    expect(main.$["android:launchMode"]).toBe("singleTask");
  });

  it("leaves third-party activities (Plaid LinkActivity) alone", () => {
    const result = setAdaptiveOrientation(fakeManifest());
    const plaid = result.manifest.application[0].activity[1];
    expect(plaid.$["android:screenOrientation"]).toBe("portrait");
  });

  it("is idempotent", () => {
    const once = setAdaptiveOrientation(fakeManifest());
    const twice = setAdaptiveOrientation(once);
    expect(twice.manifest.application[0].activity[0].$["android:screenOrientation"]).toBe(
      "unspecified",
    );
  });

  it("tolerates a manifest with no application node", () => {
    expect(() => setAdaptiveOrientation({ manifest: {} })).not.toThrow();
  });
});
