# Store screenshot capture (Maestro)

Automates the store screenshots in `mobile/docs/app-store-metadata.md`. Same
flows run on the **Android emulator** now and on the **iOS Simulator / physical
iPhone** later (iOS can't be captured on Windows — needs a Mac or a device).

## What these flows do / don't cover

| Shot | Source | Flow |
|---|---|---|
| 1 Dashboard, 2 Budget, 3 Transactions, 5 Accounts, 6 Coach | consumer | `screenshots-consumer.yaml` (reliable — tab labels) |
| 4 Transaction detail | consumer | `screenshots-consumer.yaml` (taps first row by index — see caveat) |
| 9 Session notes, 10 Client dashboard | coach | `screenshots-coach.yaml` |
| 7 Onboarding welcome, 8 Onboarding bank connect | consumer (fresh acct) | `screenshots-onboarding.yaml` |

**Onboarding shots (7, 8)** need a *fresh, un-onboarded* account, which conflicts
with the onboarding-complete account the other shots require — so they use the
separate `review-onboard@…` account `seed:review` provisions. Do NOT complete the
wizard during capture; completing flips `onboarding_completed_at` and the account
stops landing on the welcome screen (re-run `seed:review --clean && seed:review`
to reset).

## Prerequisites

1. **App running** on the emulator/device — a dev or preview build:
   ```
   cd mobile
   eas build --platform android --profile preview   # or: npx expo run:android
   ```
   then install/launch it on the running emulator.
2. **Seeded review accounts with passwords** (the flows log in by password —
   magic link can't be automated). Provisions three DEV accounts: a
   onboarding-complete consumer with data, a coach connected to it, and a fresh
   un-onboarded consumer:
   ```
   REVIEW_PASSWORD=<pick-one> npm run seed:review
   # remove: REVIEW_PASSWORD=<same> npm run seed:review -- --clean
   ```
   Requires the dev Supabase service-role key in `.env.local` + a wrangler login
   with `compound-*-dev` D1 access (same prereqs as `seed:demo`). Accounts:
   `review-consumer@`, `review-coach@`, `review-onboard@makeitcompound.com`.
3. **Maestro CLI**:
   ```
   curl -fsSL https://get.maestro.mobile.dev | bash      # macOS/Linux
   # Windows: install via WSL, or use the PowerShell installer from maestro docs
   ```

## Run

```
cd mobile
maestro test -e REVIEW_EMAIL=review-consumer@makeitcompound.com \
             -e REVIEW_PASSWORD=<pw> \
             --output ../screenshots/android/consumer \
             .maestro/screenshots-consumer.yaml

maestro test -e REVIEW_EMAIL=review-coach@makeitcompound.com \
             -e REVIEW_PASSWORD=<pw> \
             --output ../screenshots/android/coach \
             .maestro/screenshots-coach.yaml
```

PNGs are named `01-dashboard.png` … `10-client-dashboard.png`.

## Resize / frame to store specs

Raw emulator captures are the device's native resolution. Stores want exact
sizes:

| Store | Required pixel size | Notes |
|---|---|---|
| iOS App Store | 1290×2796 (6.7"/6.9" portrait) | no alpha; capture on a 6.7" sim/device |
| Google Play | ≥1080 on short side, 9:16 (e.g. 1080×2400) | min 2, up to 8; 24-bit, no alpha |

For Play, capture on an emulator whose resolution already matches (e.g. a Pixel
6/7 AVD ≈ 1080×2400) and they're submission-ready. Add the caption banners from
`app-store-metadata.md` in your design tool (Figma/Canva) — Maestro captures the
raw UI, not the framed marketing image.

## Caveats / hardening

- **Transaction-detail row tap (shot 4)** taps the first list row by index +
  point. If flaky across screen sizes, add `testID="txn-row"` to the
  transaction row component and switch the flow to `tapOn: { id: "txn-row" }`.
- **Coach "Notes" tap (shot 9)** is marked `optional` — adjust the selector to
  match the actual control label on the client detail screen if it differs.
- Flows use `clearState: true` so each run logs in fresh; remove it to reuse a
  warm session.
