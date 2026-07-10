# Local Android production build (signed AAB for Play Store)

How to produce a **signed `.aab`** on this Windows machine with Gradle — for
when the EAS cloud free-plan builds are exhausted, or you just want to upload to
the Play Console manually. Mirrors what `eas build --profile production` does,
done locally.

> `eas build --local` is **not** an option here — it only supports macOS/Linux
> (Windows needs WSL2). So we drive Gradle directly.

## Prerequisites

- `android/` — Expo CNG prebuild output (`npx expo prebuild --platform android
  --no-install`), regenerated on demand. It's **gitignored**
  (`/mobile/android/` in the root `.gitignore`), so edits to it are ephemeral —
  a fresh prebuild wipes them and you must reapply the signing-config patch
  below (gotcha 3).
- **The upload keystore Play Console actually expects is `~/upload-keystore.jks`
  (alias `upload`), NOT what EAS's credentials manager hands back.** As of
  2026-06-30 the Play Console-registered upload-key fingerprint is
  `SHA1: 43:77:66:EC:CE:FB:8B:CA:CC:6A:21:7F:FD:4A:9B:8F:27:AE:0C:8B` — this
  was a manual `keytool -genkey` + a Play Console upload-key **reset**
  (`upload_certificate.pem` next to it is the exported public cert used to
  request that reset), done OUTSIDE EAS entirely. `npx eas-cli credentials -p
  android` → download existing keystore gives a DIFFERENT, EAS-managed
  keystore that Play Console will reject with "Your App Bundle is signed with
  the wrong key" — EAS's records were never updated after the reset. **Always
  verify the signature before uploading** (see below) rather than trusting
  whichever keystore file happens to be closest to hand. Password is in the
  password manager / Claude memory, not in this repo.
- JDK 17 (`java -version`) and Android SDK (`ANDROID_HOME`) installed. If only
  a newer JDK is available (e.g. JDK 25), see gotcha 4 — don't assume a newer
  JDK works just because `gradlew --version` succeeds.

## The gotchas (why a naive `./gradlew bundleRelease` is wrong)

1. **`EXPO_PUBLIC_*` are inlined into the JS bundle at build time.** They live in
   the **EAS "production" environment** (Supabase URL/anon key, Sentry DSN), NOT
   fully in local `.env`. Worse, local `.env` has `EXPO_PUBLIC_ENV=development`,
   which would **disable MFA enforcement** (the gate is production-only) and could
   point at the wrong backend. → Pull prod vars from EAS and export them so they
   win over `.env` (`@expo/env` does not override values already in `process.env`).
   **`EXPO_PUBLIC_TURNSTILE_SITE_KEY` is a profile-level var in `eas.json`, not an
   EAS-environment secret** — `env:pull` does NOT fetch it. Export it manually
   (current value in `eas.json` → `build.production.env`) or the Metro guard in
   `metro.config.cjs` aborts the bundle with "Refusing to bundle a production
   build missing required env".
2. **`versionCode`.** `eas.json`'s `cli.appVersionSource` is `"local"` (not
   `"remote"`) — the source of truth is `app.json`'s `android.versionCode`,
   which `expo prebuild` injects straight into `android/app/build.gradle`. In
   practice this is already kept in lockstep with `ios.buildNumber` by the
   local iOS build flow (see the root `mobile/CLAUDE.md`), so **no manual edit
   is needed** — just confirm `app.json`'s `android.versionCode` is ahead of
   the last Play upload before building.
3. **Signing.** A fresh `expo prebuild` output does NOT have the `MIC_UPLOAD_*`
   signing config wired — its generated `android/app/build.gradle` has
   `release { signingConfig signingConfigs.debug }` (a stock CNG default), so
   passing `-PMIC_UPLOAD_*` properties to `bundleRelease` silently does
   nothing and the AAB comes out **debug-signed** (verify with `keytool
   -printcert -jarfile app-release.aab` — if `Owner: CN=Android Debug`, it's
   wrong; cross-check the SHA1 fingerprint against Play Console → Setup → App
   integrity → App signing → "Upload key certificate" to confirm a match —
   don't just check it's *a* real cert, check it's *the* real cert, see the
   prerequisites note above). Patch
   `android/app/build.gradle` after every prebuild: add a `release` block
   under `signingConfigs` that reads `MIC_UPLOAD_STORE_FILE` /
   `MIC_UPLOAD_STORE_PASSWORD` / `MIC_UPLOAD_KEY_ALIAS` /
   `MIC_UPLOAD_KEY_PASSWORD` project properties, and point `buildTypes.release`
   at it instead of `signingConfigs.debug`.
4. **JDK version.** Gradle 8.14.3's bundled Groovy can't compile the build
   scripts on JDK 25 — `./gradlew --version` succeeds (misleadingly), but a
   real build fails fast with `Unsupported class file major version 69`. Use
   JDK 17 (or another Gradle-8.14-supported LTS). No system JDK 17 and no root
   access? A portable, no-install Temurin JDK works fine — download+extract a
   tarball (e.g. from `api.adoptium.net`) to any directory and point
   `JAVA_HOME` at it; no `sudo`/package-manager install required.
5. **Duplicate nested `react-native`.** The committed `package-lock.json` nests
   a second `react-native@0.86.0` copy under
   `node_modules/react-native/node_modules/react-native` (satisfying a peer
   range pulled in by react-native's own dev-tooling deps). Nothing in the app
   imports it, but Metro's codegen file-crawler scans it anyway and chokes on
   a newer `*NativeComponent.js` (`VirtualView`'s `onModeChange` event) that
   this project's older `@react-native/codegen` can't parse — bundling fails
   with `SyntaxError: ... Unable to determine event arguments for
   "onModeChange"`. Fixed permanently in `metro.config.cjs` via a
   `resolver.blockList` entry scoped to exactly that nested path (narrow, so
   it doesn't also block the sibling nested `@react-native/virtualized-lists`,
   which `react-native/Libraries/Lists/SectionList.js` genuinely needs).
6. **Transitive Expo-package drift = instant boot crash (the 2026-07-10
   build-58 incident).** Adding a package whose *peer* range names an Expo
   module npm doesn't have pinned installs the LATEST satisfying version at
   top level — `@expo/vector-icons` (peer `expo-font >=14.0.4`) pulled
   `expo-font@57.0.0` into an SDK 54 tree. Its Kotlin compiles against a
   newer `expo-modules-core` API, and the release build dies on EVERY launch
   with `NoSuchMethodError ... getDirectConverter ... FontLoaderModule` —
   before Sentry init, so no event. `npx expo install --check` does NOT
   catch this (it validates direct deps only, and `expo-font` wasn't one).
   Fix/prevention: pin the module as a direct dep at the SDK-bundled version
   (`npx expo install expo-font` → `~14.0.12`); before any release build run
   `npm ls expo-font expo-asset expo-constants expo-modules-core` and confirm
   ONE deduped version per package, matching the `expo`-nested copy.
7. **Stale `createReleaseUpdatesResources` output = assets missing from the
   embedded update manifest (blank tab icons, 2026-07-10).** The expo-updates
   Gradle task that generates `app.manifest` (the asset index expo-asset
   consults at runtime because updates are enabled) can stay UP-TO-DATE
   across `npm install`s that add new bundled assets. Result: the new asset
   (e.g. the Ionicons .ttf) IS in the APK's `res/raw` but NOT in
   `app.manifest`, so expo-asset resolves `uri: ''` and throws
   `ExpoAsset.downloadAsync ... Unable to download asset from url:` — icon
   fonts never load (the font entries are simply absent, so nothing renders).
   After adding any dependency that bundles assets (fonts/images),
   force-regenerate before building:
   `rm -rf android/app/build/generated/assets/createReleaseUpdatesResources`.
   Verify the built AAB: `unzip -p .../app-release.aab base/assets/app.manifest`
   — `commitTime` must be NOW and the asset list must include your new types
   (`ttf`, not just `png`).

## Steps

```bash
cd mobile

# 0. Prebuild native android/ if it doesn't exist yet.
npx expo prebuild --platform android --no-install

# 1. Pull the production EXPO_PUBLIC_* vars from EAS (Supabase + Sentry DSN).
#    (SENTRY_AUTH_TOKEN stays server-only — only affects sourcemap upload.)
npx eas-cli env:pull --environment production --path ./.env.eas-prod --non-interactive

# 2. Confirm app.json's android.versionCode is ahead of the last Play upload
#    (appVersionSource is "local" — prebuild already injected it into
#    android/app/build.gradle; no manual edit needed, see gotcha 2 above).

# 2b. Patch android/app/build.gradle's signingConfigs (gotcha 3 — a fresh
#     prebuild does NOT wire this up): add, alongside the existing `debug {}`
#     block inside `signingConfigs { }`:
#       release {
#           if (project.hasProperty('MIC_UPLOAD_STORE_FILE')) {
#               storeFile file(MIC_UPLOAD_STORE_FILE)
#               storePassword MIC_UPLOAD_STORE_PASSWORD
#               keyAlias MIC_UPLOAD_KEY_ALIAS
#               keyPassword MIC_UPLOAD_KEY_PASSWORD
#           }
#       }
#     and change buildTypes.release's `signingConfig signingConfigs.debug` to:
#       signingConfig project.hasProperty('MIC_UPLOAD_STORE_FILE') ? signingConfigs.release : signingConfigs.debug

# 3. Build the signed AAB with prod env + keystore. .env.eas-prod gives the
#    EAS secrets; the exports cover the eas.json profile-level vars that
#    aren't in the EAS environment (EXPO_PUBLIC_TURNSTILE_SITE_KEY is NOT an
#    EAS secret — see gotcha 1 — pull its current value from eas.json).
set -a; . ./.env.eas-prod; set +a
export EXPO_PUBLIC_ENV=production
export EXPO_PUBLIC_API_URL=https://makeitcompound.com
export EXPO_PUBLIC_TURNSTILE_SITE_KEY="0x4AAAAAADP_eYkQBV_NnLWY"
# Disable Sentry sourcemap auto-upload — it needs SENTRY_AUTH_TOKEN + --org,
# which are server-only (EAS secret). Without this the build fails on
# ":app:createBundleRelease...SentryUpload" with "An organization ID or slug
# is required". The app still reports errors; only sourcemap symbolication is
# skipped (fine for a test build).
export SENTRY_DISABLE_AUTO_UPLOAD=true
# JAVA_HOME must point at a JDK 17 (see gotcha 4) and ANDROID_HOME at the SDK.
cd android
./gradlew :app:bundleRelease \
  -PMIC_UPLOAD_STORE_FILE=~/upload-keystore.jks \
  -PMIC_UPLOAD_STORE_PASSWORD=<password — see prerequisites note above> \
  -PMIC_UPLOAD_KEY_ALIAS=upload \
  -PMIC_UPLOAD_KEY_PASSWORD=<same password>
```

Do not hardcode the password into any tracked file. For an APK instead of an
AAB use `:app:assembleRelease`.

**Verify the signature before uploading** — don't trust a green `BUILD
SUCCESSFUL` alone (gotcha 3 fails silently, and gotcha "wrong keystore" fails
just as silently — Gradle happily signs with whatever keystore you point it
at, it doesn't know which one Play Console expects):

```bash
keytool -printcert -jarfile android/app/build/outputs/bundle/release/app-release.aab
# SHA1 must read 43:77:66:EC:CE:FB:8B:CA:CC:6A:21:7F:FD:4A:9B:8F:27:AE:0C:8B
# (re-confirm against Play Console → Setup → App integrity → App signing if in doubt —
# this fingerprint can change if the upload key is ever reset again).
# Owner must NOT be "CN=Android Debug".
```

## Output

`android/app/build/outputs/bundle/release/app-release.aab` — upload this to the
Play Console (internal/alpha testing track).

## Cleanup

- `rm mobile/.env.eas-prod` after the build — it contains the prod anon key
  (gitignored, but don't leave it lying around).
- Any `android/` changes (incl. the signing-config patch) are gitignored; a
  future `expo prebuild --clean` regenerates the folder and you'll re-apply
  the patch in step 2b.

## Notes / caveats

- Because this is a real production bundle, **MFA is enforced** (`EXPO_PUBLIC_ENV=
  production`) — testers will be required to set up/enter TOTP. That's intended.
- First Gradle build is slow (Hermes + native compile, ~10–20 min). Subsequent
  builds reuse the cache.
