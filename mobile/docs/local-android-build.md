# Local Android production build (signed AAB for Play Store)

How to produce a **signed `.aab`** on this Windows machine with Gradle — for
when the EAS cloud free-plan builds are exhausted, or you just want to upload to
the Play Console manually. Mirrors what `eas build --profile production` does,
done locally.

> `eas build --local` is **not** an option here — it only supports macOS/Linux
> (Windows needs WSL2). So we drive Gradle directly.

## Prerequisites (already set up on this machine)

- `android/` exists (Expo CNG prebuild output). It's **gitignored**
  (`/mobile/android/` in the root `.gitignore`), so edits to it are ephemeral
  and non-destructive to git — but a `expo prebuild --clean` wipes them.
- `credentials/android/keystore.jks` + `credentials.json` — the **upload
  keystore** EAS manages, exported locally. Passwords live in `credentials.json`.
- `android/app/build.gradle` `release` signingConfig reads the keystore from
  `MIC_UPLOAD_*` Gradle properties (already wired).
- JDK 17 (`java -version`) and Android SDK (`ANDROID_HOME`) installed.

## The three gotchas (why a naive `./gradlew bundleRelease` is wrong)

1. **`EXPO_PUBLIC_*` are inlined into the JS bundle at build time.** They live in
   the **EAS "production" environment** (Supabase URL/anon key, Sentry DSN), NOT
   fully in local `.env`. Worse, local `.env` has `EXPO_PUBLIC_ENV=development`,
   which would **disable MFA enforcement** (the gate is production-only) and could
   point at the wrong backend. → Pull prod vars from EAS and export them so they
   win over `.env` (`@expo/env` does not override values already in `process.env`).
2. **`versionCode`.** `eas.json` uses `appVersionSource: "remote"` with
   `autoIncrement`, so the EAS server owns the number. Local `android/app/build.gradle`
   still says `versionCode 1` (prebuild placeholder). Play rejects a versionCode
   ≤ the last upload. → Manually set `versionCode` to the next integer (check the
   last remote value: a cloud build log line `Incrementing versionCode from N to
   N+1`, or the Play Console). As of 2026-06-18 the next value was **32**.
3. **Signing.** `release` is only signed when the `MIC_UPLOAD_*` properties are
   passed; otherwise the AAB is unsigned/debug-signed and Play rejects it.

## Steps

```bash
cd /c/make-it-compound/mobile

# 1. Pull the production EXPO_PUBLIC_* vars from EAS (Supabase + Sentry DSN).
#    (SENTRY_AUTH_TOKEN stays server-only — only affects sourcemap upload.)
npx eas-cli env:pull --environment production --path ./.env.eas-prod --non-interactive

# 2. Bump versionCode in android/app/build.gradle (defaultConfig) to the next
#    integer ahead of the last Play upload (e.g. 32). versionName stays 1.0.0.

# 3. Build the signed AAB with prod env + keystore. .env.eas-prod gives the
#    EAS secrets; the two exports cover the eas.json profile-level vars that
#    aren't in the EAS environment.
set -a; . ./.env.eas-prod; set +a
export EXPO_PUBLIC_ENV=production
export EXPO_PUBLIC_API_URL=https://makeitcompound.com
# Disable Sentry sourcemap auto-upload — it needs SENTRY_AUTH_TOKEN + --org,
# which are server-only (EAS secret). Without this the build fails on
# ":app:createBundleRelease...SentryUpload" with "An organization ID or slug
# is required". The app still reports errors; only sourcemap symbolication is
# skipped (fine for a test build).
export SENTRY_DISABLE_AUTO_UPLOAD=true
cd android
./gradlew :app:bundleRelease \
  -PMIC_UPLOAD_STORE_FILE=C:/make-it-compound/mobile/credentials/android/keystore.jks \
  -PMIC_UPLOAD_STORE_PASSWORD=<credentials.json keystorePassword> \
  -PMIC_UPLOAD_KEY_ALIAS=<credentials.json keyAlias> \
  -PMIC_UPLOAD_KEY_PASSWORD=<credentials.json keyPassword>
```

The passwords/alias are in `mobile/credentials.json` (do not hardcode them into
any tracked file). For an APK instead of an AAB use `:app:assembleRelease`.

## Output

`android/app/build/outputs/bundle/release/app-release.aab` — upload this to the
Play Console (internal/alpha testing track). Confirm the embedded versionCode
matches what you set (`bundletool` or the Play Console shows it).

## Cleanup

- `rm mobile/.env.eas-prod` after the build — it contains the prod anon key
  (gitignored, but don't leave it lying around).
- The `versionCode` edit and any `android/` changes are gitignored; a future
  `expo prebuild --clean` regenerates them (you'll re-apply the versionCode bump).

## Notes / caveats

- A new `versionCode` here is independent of EAS's remote counter. Keep them from
  colliding: if you later resume cloud builds, the remote counter (32 → 33…)
  should stay ahead of whatever you uploaded manually.
- Because this is a real production bundle, **MFA is enforced** (`EXPO_PUBLIC_ENV=
  production`) — testers will be required to set up/enter TOTP. That's intended.
- First Gradle build is slow (Hermes + native compile, ~10–20 min). Subsequent
  builds reuse the cache.
