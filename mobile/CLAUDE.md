# Compound Mobile — Local Context

Root `CLAUDE.md` is the operational playbook (Mobile Development rules, deploy,
parity). This file adds the mobile-local conventions that are easiest to get
wrong in place. Read [docs/session-handoff.md](docs/session-handoff.md) before
any substantial mobile work.

## Local production build (when EAS cloud quota is exhausted)

Use a local Xcode archive + `eas submit`. All four `EXPO_PUBLIC_*` vars **must** be exported in the shell before running xcodebuild — they are inlined by Metro at bundle time, not at runtime. Missing vars either crash the app on launch (Supabase throws at module load before Sentry inits — the 2026-06-26 build-45 incident) or silently break auth (Turnstile never renders → `captcha_failed`).

**If app.json changed since the last archive (plugins, updates config, any
`expo.*` key): run `npx expo prebuild --platform ios` then `cd ios && pod
install` BEFORE archiving.** The archive flow reuses the existing `ios/`
directory, and app.json only reaches the native `Expo.plist`/`Info.plist` via
prebuild — the 2026-07-28 lesson: build 67 shipped with the
`updates.requestHeaders` channel fix in app.json but WITHOUT it in
`Expo.plist`, so its EAS Update requests still 400'd (no `expo-channel-name`
header). Verify after prebuild:
`grep -A3 EXUpdatesRequestHeaders ios/Compound/Supporting/Expo.plist` must
show `expo-channel-name → production`.

```sh
# 1. Bump buildNumber in app.json (ios.buildNumber + android.versionCode)

# 2. Export all four required vars
export EXPO_PUBLIC_SUPABASE_URL="https://vhtgxnhchlbucrkonogx.supabase.co"
export EXPO_PUBLIC_SUPABASE_ANON_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZodGd4bmhjaGxidWNya29ub2d4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg4NTU5NTYsImV4cCI6MjA5NDQzMTk1Nn0.q1jBG273pVngtDXjtbkRLy4T1mlST5x5QL3z4Qc0gGQ"
export EXPO_PUBLIC_SENTRY_DSN="https://bf927ebe80a9fde25483b56b98f66358@o4511429637767168.ingest.us.sentry.io/4511429641830400"
export EXPO_PUBLIC_TURNSTILE_SITE_KEY="0x4AAAAAADP_eYkQBV_NnLWY"
export EXPO_PUBLIC_ENV="production"
export EXPO_PUBLIC_API_URL="https://makeitcompound.com"

# 3. Archive (~15 min first run, ~5 min with warm cache)
xcodebuild archive \
  -workspace ios/Compound.xcworkspace \
  -scheme Compound \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -archivePath ios/build/Compound-<N>.xcarchive \
  DEVELOPMENT_TEAM=JQNRD4PU7B \
  CODE_SIGN_STYLE=Automatic \
  NODE_ENV=production \
  SENTRY_ALLOW_FAILURE=true

# 4. Patch build number (Xcode caches old value from DerivedData — app.json change alone is not enough)
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion <N>" \
  ios/build/Compound-<N>.xcarchive/Products/Applications/Compound.app/Info.plist

# 5. Export IPA
xcodebuild -exportArchive \
  -archivePath ios/build/Compound-<N>.xcarchive \
  -exportPath ios/build/Compound-<N>-export \
  -exportOptionsPlist ios/build/output/ExportOptions.plist

# 6. Submit to TestFlight (must be logged in: npx eas-cli login)
npx eas-cli submit --profile production --platform ios \
  --path ./ios/build/Compound-<N>-export/Compound.ipa --non-interactive
```

**After any `npm install` OR any committed dependency change — mandatory steps before archiving:**
1. **Verify the installed tree actually matches the lockfile** — a pin committed to
   package.json/package-lock proves nothing about `node_modules` (the 2026-07-11
   iOS 59/60 incident: lockfile said `expo-font@14.0.12`, disk had `57.0.0`, and
   autolinking silently linked NO ExpoFont pod → crash on every launch). When in
   doubt run `npm ci`, then spot-check:
   `grep '"version"' node_modules/expo-font/package.json` vs the lockfile.
   **Also confirm the Expo config evaluates** (10s, catches a never-installed
   config-plugin package BEFORE a 15-min archive — the 2026-07-27 build-66
   failure: `expo-iap` was in package.json/lock/app.json plugins but not on
   disk → `PLUGIN_NOT_FOUND` killed the archive in the EXConstants script
   phase): `node -e "const {getConfig}=require('@expo/config');
   getConfig(process.cwd(),{skipSDKVersionRequirement:true}); console.log('OK')"`
2. `rm -rf node_modules/react-native/node_modules/react-native` — npm always reinstalls the nested RN 0.86.0 peer-dep; Metro's expo-updates asset scan hits it and fails the archive with "Unable to determine event arguments for onModeChange"
3. `cd ios && pod install` — any new package with native iOS code needs its pod linked. Then confirm the expected pods landed: `grep ExpoFont ios/Podfile.lock` must hit (autolinking SKIPS silently when a module's package version doesn't match the SDK).
4. **After archiving, before submitting:** `strings <archive>/Products/Applications/Compound.app/Compound | grep -ci expofont` must be > 0 (native module compiled in); use ExpoAsset/ExpoSecureStore as positive controls for the strings method.

**Required xcodebuild flags — all four are non-negotiable:**
- `DEVELOPMENT_TEAM=JQNRD4PU7B CODE_SIGN_STYLE=Automatic` — signing fails without these even when Xcode GUI has the team set
- `SENTRY_ALLOW_FAILURE=true` — sentry-cli wraps the Metro bundle phase and exits non-zero (failing the archive) if `SENTRY_AUTH_TOKEN` is missing, which it always is in local shells
- `NODE_ENV=production` — required for the metro.config.cjs guard to fire and validate the four required vars

**Metro guard** (`metro.config.cjs`) blocks any production bundle missing `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, or `EXPO_PUBLIC_TURNSTILE_SITE_KEY` — fails at bundle time with a clear error instead of crashing on launch.

**Read the real exit code (2026-07-27 build-66 lesson):** never gate on
`xcodebuild … | tail -5` — the pipeline reports *tail's* exit code, so a failed
archive reads as success (build 66 "succeeded" with no archive on disk).
Redirect to a log (`> /tmp/archive.log 2>&1`), branch on `$?`, and confirm the
`.xcarchive/Products/Applications/Compound.app` path exists before patching it —
PlistBuddy silently *creates* a bogus plist at a nonexistent path.

**Sentry symbolication + the LAN DNS blocker (2026-07-28):**
- Events DO send from production builds (DSN inlined via `EXPO_PUBLIC_SENTRY_DSN`,
  `enabled` gates on `EXPO_PUBLIC_ENV === "production"`, init in `lib/sentry.ts`
  before render). Sentry receives error/crash events + 10% traces — not console logs.
- **JS stacks are UNSYMBOLICATED unless the archive shell exports
  `SENTRY_AUTH_TOKEN`** (`SENTRY_ALLOW_FAILURE=true` masks the failed upload by
  design). A valid token lives in the web repo's `env.sentry-build-plugin` —
  export it before `xcodebuild archive` for symbolicated builds.
- **The office/home LAN DNS (192.168.50.203 Pi-hole-class blocker) blackholes
  `sentry.io` AND `*.ingest.us.sentry.io` to 0.0.0.0.** Consequences: (1)
  source-map/dSYM uploads fail from this network even with a valid token
  ("Could not connect … after 3 ms"); (2) **any test device on this Wi-Fi
  sends ZERO Sentry events** — a silent no-events run on local Wi-Fi is the
  blocker, not a broken app. Fix: allowlist both hosts in the DNS blocker, or
  build/test on hotspot/VPN. Post-hoc upload works once network is clear:
  `sentry-cli sourcemaps upload --org make-it-compound --project make-it-compound
  <BuildProductsPath>/main.jsbundle <DerivedSources>/main.jsbundle.map` and
  `sentry-cli debug-files upload --org make-it-compound --project make-it-compound
  <archive>/dSYMs` (artifacts persist in DerivedData + the .xcarchive).
- Cloud signing note: `-exportArchive` intermittently fails `No signing
  certificate "iOS Distribution" / No Account for Team` (no Distribution cert
  lives in the local keychain; export rides an Xcode Apple-ID session). A later
  retry succeeded with no local change — retry first; if it persists, re-auth
  in Xcode → Settings → Accounts. Root cause unproven.

## Toasts & native modals

A RN `<Modal>` paints in a separate native window ON TOP of the app root, so a
toast rendered only by `ToastProvider` at the root is HIDDEN behind any open
sheet — the user sees the action silently do nothing (the 2026-06-25 home-value
"Get Estimate" bug). The fix: `ToastOutlet` (in `components/ui/Toast.tsx`)
reads the shared toast context and is rendered BOTH at the root AND inside every
`<Modal>`-based overlay (`BottomSheet`, `ActionSheet`). Modals preserve React
context, so the in-modal outlet shows the same toast on top of the sheet; the
root copy sits harmlessly behind it. **Any new component that renders a native
`<Modal>` must render `<ToastOutlet />` inside it** — guarded by
`__tests__/components/toastOverModal.test.ts`. For form-style sheets, prefer an
inline error (e.g. `AddHomeSheet`) over a toast anyway.

## Adaptive layout & orientation (large screens, 2026-07-06)

Android 16 ignores orientation/resizability restrictions on large screens
(≥600dp smallest dimension — tablets, unfolded foldables) for apps targeting
SDK 36, so the app must render correctly there. The adaptive foundation
(Android-only; iOS stays phone-portrait via app.json):

- **Constants live in `constants/layout.ts`** (`WIDE_SCREEN_MIN_DP` 600,
  `CONTENT_MAX_WIDTH` 672 = web `max-w-2xl`, `SHEET_MAX_WIDTH` 640). Consume
  via inline `style` — never re-hardcode the numbers as NativeWind
  arbitrary-value classes.
- **Branching on size:** `hooks/useBreakpoint.ts` (`{ width, height, isWide }`,
  window-based so split-screen/foldable resizes just work). **Never snapshot
  `Dimensions` at module scope** — it goes stale on fold/unfold/split-screen.
- **Width caps are centralized:** `Screen` caps + centers its content column
  (both plain and scrollable modes; `fullWidth` prop opts out), `BottomSheet`
  floats centered at `SHEET_MAX_WIDTH` (all corners rounded + bottom gap;
  the extra dismissal travel is `bottomSheetSnaps`'s `hiddenExtra` param),
  `ActionSheet` and `TabBar`'s tab row are capped the same way. A surface
  rendered OUTSIDE `Screen` (root overlays like `AppLock`, the auth welcome
  screen) must cap its own content — same pattern, same constant.
- **Orientation:** phones lock to portrait at RUNTIME
  (`lib/orientation.ts` + `useAdaptiveOrientation` in `app/_layout.tsx`,
  expo-screen-orientation); the policy keys off the PHYSICAL screen
  (`Dimensions.get("screen")`), not the window, so tablet split-screen never
  wrongly locks. The Android manifest lock is rewritten to `"unspecified"` by
  `plugins/withAndroidAdaptiveOrientation.js` — app.json's top-level
  `"orientation": "portrait"` must STAY (it drives iOS). Native change:
  plugin + expo-screen-orientation only take effect in a fresh native build.
- Plaid's `LinkActivity` carries its own portrait lock inside the SDK — not
  ours to fix; Android 16 ignores it on large screens.

## Dark Mode

The app uses the semantic token system in `constants/colors.ts`, resolved from
`packages/shared/brand.ts` (`lightTokens` / `darkTokens`).

**Dark palette philosophy (2026-06-11 ink pivot):**
Dark surfaces are near-neutral ink (`ink900 #0E1512` page, `ink800 #151F1B`
cards, `ink750 #1A2520` sheets/popovers, `ink700 #1F2C27` inputs/skeletons/
progress tracks) — near-black with a faint green undertone, NOT all-green.
The brand greens (Pine `#1C8A64`, Mint `#5FC79B`) and gold (`#F2BD55`) are
accent colors that pop against these neutral surfaces. Green = interactive/
active/success, gold = warning/premium, low-alpha white = borders/structure.
The deep-evergreen `dark-900…100` scale still exists for decorative brand
surfaces (gradients, featured cards) only. (The web portal adopted the same
ink scale on 2026-06-11 — both platforms now share one dark palette, and
`packages/shared/brand.ts` is the canonical token source for all four
definition sites.)

**Rules:**
- Never hardcode a hex value in a screen or component; never reference brand
  primitives directly — add/use a semantic token.
- Inline styles / SVG / Reanimated / third-party props: read `colors.token`
  inside render (the object is getter-backed and theme-dynamic — never
  snapshot `colors.x` into a module-level constant), or `useColors()` when
  re-render on theme flip must be guaranteed.
- **How an in-app theme flip actually reaches inline reads:** toggling the
  theme updates `ThemeProvider` state, which re-renders only its context
  consumers; a screen subtree otherwise bails out (stable `children` prop), so
  var()-backed NativeWind classes flip live but inline `colors.x` reads would
  keep their stale value. `components/layout/Screen.tsx` closes this: it
  consumes `useTheme()` and **re-keys its root View on `resolved`**, so every
  mounted screen's body (incl. memoized FlashList rows) remounts on a
  light↔dark flip and all inline reads re-evaluate. Consequence: a theme
  toggle resets screen-local transient state (scroll, unsaved inputs) — fine
  for a deliberate, rare action. Chrome rendered OUTSIDE `Screen` (the
  navigator's `TabBar`, root `Toast`/`OfflineBanner`) can't ride the remount,
  so those consume `useColors()` directly. If you add persistent UI outside
  `Screen`, do the same.
- NativeWind: use the semantic classes (`bg-background`, `bg-surface`,
  `text-foreground`, `text-muted-foreground`, `border-border`, …) — they are
  var()-backed and flip live. Opacity modifiers (`bg-primary/50`) do NOT work
  on var()-backed tokens — use a dedicated token (`warningSurface`, …).
- Dark `colors.muted` is `ink700 #1F2C27` — deliberately LIGHTER than the
  card so skeletons, ProgressArc tracks, and washes stay visible on cards.
- Primary button fill in dark is `pineDeep #1A8560`, not flat pine — white
  labels on `#1C8A64` fail WCAG 4.5:1 (4.31).
- The Appearance screen is `(app)/settings/appearance` (System default /
  Light / Dark); preference persists in secure-store `mic-theme-mode`.
- System chrome follows the resolved theme automatically (root `_layout.tsx`):
  StatusBar style, Android nav-bar button style (`expo-navigation-bar`;
  edge-to-edge means only the button style is settable), and keyboard
  appearance (`Input` wrapper + the direct `TextInput`s in auth OTP cells and
  the coach note editor pass `keyboardAppearance={resolved}`).
- Splash: `app.json` expo-splash-screen plugin carries
  `dark.backgroundColor #0E1512`; light stays `#FBFAF4`.
- The category color presets in `settings/categories.tsx` are the one
  sanctioned hex list (user-pickable data, mirrors the web manager).
- Always test both OS light and OS dark (and the in-app override) before
  shipping a new screen.

**Verified contrast (2026-06-11, WCAG):** `#F0F2F1` on page 16.5 / on card
15.0; textSecondary 7.0+; textTertiary 3.5 (≥3:1 captions only); mint on card
8.1; gold-light on card 9.8; `#F28B82` error on card 7.1; white on
`pineDeep` 4.6. tabBarInactive ≈3.0 (icons, ≥3:1).
