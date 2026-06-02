# Maestro — Screenshot Suite

This directory contains [Maestro](https://maestro.mobile.dev) flows that
boot the app on a simulator, tap through every screen, and capture a
screenshot at each step. The output lands in
`apps/mobile/maestro/screenshots/` — those are the real, production-
rendered screenshots you'd paste into a PR or an App Store listing.

## One-time setup

```bash
# macOS / Linux
curl -fsSL "https://get.maestro.mobile.dev" | bash
# verify
maestro --version
```

Plus an iOS simulator (Xcode → `iPhone 16` simulator) or an Android
emulator (Android Studio).

## Building the app for Maestro

The flows assume the app is already installed on the running simulator.
Build with EAS dev client (recommended — includes Plaid native module):

```bash
cd apps/mobile
npx eas build --profile development --platform ios --local
# install the .app onto the booted simulator:
xcrun simctl install booted ./build-*.app
```

For Android: `npx eas build --profile development --platform android --local`
then `adb install build-*.apk`.

## Seeding test data

Real screenshots need realistic data. We bypass the real auth flow with
a `MAESTRO_BEARER` env var that the app reads from
`Constants.expoConfig.extra.maestroBearer` and pre-fills as the session.
Set it to a long-lived service-account JWT scoped to the demo Supabase
project. **Never** ship a real production token.

```bash
export MAESTRO_BEARER="ey..."     # Supabase JWT for the seeded demo user
```

## Run the whole suite

```bash
cd apps/mobile/maestro
maestro test --output ../maestro-output flows/
```

Screenshots written by each flow appear in
`apps/mobile/maestro/screenshots/<screen-name>.png`.

## Single flow

```bash
maestro test flows/01-dashboard.yaml
```

## CI

The GitHub Actions workflow at
`.github/workflows/mobile-screenshots.yml` runs this suite on every PR
that touches `apps/mobile/`. Screenshots are uploaded as workflow
artifacts and attached to PR comments. See that file for the full job.

## Adding a new flow

1. Create `flows/NN-<name>.yaml`.
2. Start with the `init.yaml` snippet (launches the app to the
   dashboard with the test session preloaded).
3. End with `- takeScreenshot: ../screenshots/<name>` so CI picks it up.
4. Open a PR — CI runs the new flow on first push.
