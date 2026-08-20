# Mobile Sessions 1–3 Handoff (build complete)

> **2026-08-20 — PYF savings-target BASIS (take_home | gross); mobile MIRRORED.**
> `GET /api/pay-yourself-first/summary` gained two optional fields:
> `savingsTargetBasis` (absent = `take_home`, the only meaning older builds
> have) and `transferPretaxCents`. On the `gross` basis the target is a share of
> declared GROSS pay and `transferSavedCents` **includes** the employee's own
> prorated 401(k)/HSA — so a client showing a "you moved $X" figure must
> subtract `transferPretaxCents` rather than relabel the total. Employer match
> is never included. `PayYourselfFirstSection` mirrors the web card: "of gross
> pay" next to the target plus an "includes $X from your 401(k)/HSA · $Y to move
> from checking" line. An older build degrades correctly — it ignores both
> fields and shows the combined total against the target, which is still true,
> just unattributed. **Only PYF has a basis**: 50/30/20, zero-based and envelope
> partition spending and are mathematically stuck on take-home (their
> allocations must sum to money that actually arrives), so there is no basis
> field to mirror for them.

> **2026-08-20 — pre-tax added to the wealth-building card; NO mobile code
> change needed.** Declared 401(k)/employer-match/HSA never appear as
> transactions, so the transfer rollup structurally could not see them — a
> household saving purely through payroll deferral read $0. `GET
> /api/wealth-building` now also returns `pretaxOwnCents`, `pretaxMatchCents`
> and `combinedCents`, all **optional** and absent when the household declared
> no pre-tax buckets. They are prorated onto the same month-to-date window as
> the transfer sums (`proratePretaxForWindow`) — the monthly declared figures
> must never be added raw to a month-to-date total. **`totalCents` is
> deliberately UNCHANGED (transfers only)** so an older build's headline and its
> `totalCents <= 0` auto-hide keep their exact current meaning. A client that
> renders the new fields should auto-hide on `combinedCents ?? totalCents <= 0`
> and keep the employer match on its own row — it counts toward the future but
> is not the user's own saving. **Nothing is deferred here in the parity sense:
> mobile has no wealth-building screen at all** — `api.wealthBuilding()` and
> `queryKeys.wealthBuilding` are wired but unconsumed, so there is no UI to
> mirror. Whoever builds that screen gets the pre-tax fields for free.

> **2026-08-18 — wealth-building numbers change; NO mobile code change.** The
> "money moved toward savings" sum is now direction-aware
> (`sumEarmarkedContributions`, lib/savings/earmarked.ts) and additionally
> credits paycheck splits deposited straight into a linked savings account.
> `GET /api/wealth-building` calls the same shared helper and its
> `WealthBuildingResponse` shape is UNCHANGED (`savingCents`/`investingCents`/
> `totalCents`/`monthsBack`), so mobile inherits the correction with no client
> edit and nothing is deferred. **Expect the card's value to MOVE, sometimes
> down**: a mis-tagged WITHDRAWAL out of a linked savings/investment account
> used to be credited as saving and no longer is (prod case: $5,500 withdrawn
> read as $5,500 saved). A household whose only "saving" was such withdrawals
> now correctly totals 0 and the card auto-hides on `totalCents <= 0` — that is
> the intended outcome, not a regression. The savings-rate *breakdown*
> (`grossRatePct`, the reveal card) remains web-only — no REST route, no mobile
> screen — so there is nothing to mirror there.

> **2026-08-01 — Apple IAP LIVE (build 68 approved + released) · Play
> Billing G4 IN TREE (Android purchase UI).** Build 68 shipped after a
> 3.1.2 metadata-only rejection (Terms-of-Use link added to the App
> Description — the in-app PlanPicker links were already compliant).
> Production Server API + webhook round-trip verified same day. The Android
> side now mirrors iOS: `lib/iap.ts` is dual-platform (`isIapAvailable` =
> ios OR android; Android purchase = `requestPurchase` with
> `subscriptionOffers:[{sku, offerToken}]` + `obfuscatedAccountId` = user id
> → POST `/api/billing/google/verify` with the unified
> `purchase.purchaseToken` → finishTransaction, failures swallowed since the
> SERVER acknowledges), `PlanOption` carries the Play base-plan `offerToken`
> (from `subscriptionOffers[].offerTokenAndroid`, classified by
> `(productId, basePlanIdAndroid)` via `classifyGooglePlayProduct` — Play
> products are `base`/`plus` × `monthly`/`annual`), PlanPicker/Paywall/
> settings/PlusUpsell all show purchase UI on Android with store-appropriate
> copy, and store-billed google rows get the policy-MANDATORY "Manage in
> Google Play" deep link (`play.google.com/store/account/subscriptions?sku=…`).
> Paddle-billed rows on Android keep the URL-free G0 copy. **All Part 2
> mobile changes are PURE JS** — expo-iap's native module + the BILLING
> permission are already in the build-68 Android AAB (uploaded to Internal
> testing 2026-08-01 to unlock Play Console subscriptions), so this ships to
> installed apps via EAS Update; no new native build needed. Server stays
> dark until `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` is set (then G5
> license-tester matrix). New stable codes in `messages.ts`:
> `google_not_configured`/`google_unavailable`/`purchase_pending` (pending →
> INFO toast, not error).

> **2026-07-28 — iOS build 67 (the native expo-iap build required below)
> archived + submitted to TestFlight.** Builds 66 (2026-07-27, Xcode-direct 65
> in between) preceded it after a failed first 66 attempt: `expo-iap` was
> committed everywhere but never installed → Expo config eval threw
> `PLUGIN_NOT_FOUND` and killed the archive (fix: `npm ci` + `pod install`;
> `ExpoIap 4.7.1` + `openiap 2.4.4` in Podfile.lock; binary strings-check hits
> expoiap/openiap and StoreKit is linked; camera strings intact, no mic key).
> Three new gotchas documented in mobile/CLAUDE.md: (1) never gate an archive
> on `xcodebuild | tail` — tail's exit code masked the failed build-66 archive;
> (2) the pre-archive Expo-config eval check; (3) Sentry — build 67 archived
> with `SENTRY_AUTH_TOKEN` exported (from web `env.sentry-build-plugin`) but
> uploads were blocked by the LAN DNS blocker (192.168.50.x), which blackholes
> sentry.io AND the ingest host → local-Wi-Fi test devices send ZERO Sentry
> events; allowlist both hosts or use hotspot/VPN; post-hoc upload commands in
> mobile/CLAUDE.md (build-67 map + dSYM artifacts preserved on disk).
> NOTE: the root CLAUDE.md mobile pre-launch checklist still carries the
> 2026-06-24 "No native IAP" item — stale, superseded by the Apple IAP contract.

> **2026-07-27 — Apple IAP Phase 4 IN TREE (build 67 must be a NATIVE build).**
> The iOS purchase flow is fully wired: `expo-iap@4.7.1` (+ `"expo-iap"` in
> app.json plugins — native module, so JS-only EAS Updates canNOT ship this),
> `lib/iap.ts` (purchase = requestPurchase with `appAccountToken` = user id →
> POST `/api/billing/apple/verify` → only then finishTransaction — an
> interrupted verify replays via Restore; `transaction_not_found` retried ×3
> as Apple propagation lag), `components/billing/PlanPicker.tsx` (store-
> localized prices ONLY, period toggle, Restore Purchases, 3.1.2 auto-renew
> disclosure + Terms/Privacy links), wired into the Paywall
> (trial_expired/lapsed states; `past_due` on an Apple row deep-links "Manage
> in App Store" instead — never a second purchase) and settings/subscription
> ("Choose Your Plan" card — deliberately visible during the free trial: it's
> how App Review FINDS the IAP; review notes must point there). Visibility =
> `canPurchaseSubscription` (iOS-only; hidden for coaches, sponsored,
> `householdCovered` — new additive-optional boot field — and any live paid
> sub). `PlusUpsellCard` iOS now routes "View plans →" to that card; Android
> remains bare (G0 anti-steering, unchanged until Play Billing).
> **Build-67 checklist (Mac):** npm ci sanity → rm nested RN → `pod install`
> → `grep ExpoIap ios/Podfile.lock` MUST hit → bump 66→67 → archive per
> CLAUDE.md → `strings` check for expoiap → TestFlight. Then simulator-
> screenshot the PlanPicker for the four ASC review-screenshot slots.
> Verified here: tsc clean, vitest 194/194, expo export ok.

> **2026-07-22 — G0 Play anti-steering copy hardening IN TREE (not yet
> shipped).** Context: iOS build 66 was REJECTED under 3.1.1 (no IAP for the
> subscription) — full plan in `docs/apple-iap-plan.md`; the live Android
> listing had the same steering copy ("Choose a plan at makeitcompound.com"),
> which is the one thing Google's consumption-only allowance forbids. All
> purchase-adjacent surfaces now branch on `Platform.OS === "android"` to
> Netflix-style copy (no URL, no "manage on the web", no billing CTA):
> the subscription-gate `Paywall` (all four states + the bold domain line,
> `app/(app)/_layout.tsx`), `settings/subscription.tsx`, `PlusUpsellCard`
> (domain line hidden on Android; the four caller `body` strings dropped
> their "Manage your plan on the web." sentence on BOTH platforms — it was
> redundant with the card's domain line on iOS), and the coach
> `LapsedSubBanner` (`app/(coach)/_layout.tsx`) — previously a Pressable
> that OPENED THE BROWSER to web billing, the worst offender; on Android
> it's now a non-tappable informational View. Benign mentions left alone:
> legal links, coach profile settings links, the archived-transactions
> export note, Turnstile baseUrl. iOS copy is UNCHANGED (interim until the
> Phase-4 IAP PlanPicker replaces these surfaces). Pure JS → ships via EAS
> Update or the next Android build (bump versionCode when building).
> **Review rule going forward: never add a URL/website mention to an
> Android-visible purchase-context string.** Verified: tsc clean, vitest
> 182/182, expo export ok.

> **2026-07-21 — HSA vault: mobile parity SHIPPED. FIRE plan screen:
> deferred (the one remaining web-only surface from this feature pair).**
> Web shipped `/app/hsa` and `/app/plan` (both Compound Plus). Mobile now
> has full HSA-vault parity, all pure JS → ships via EAS Update, no native
> build: vault screen (`app/(app)/hsa.tsx`, Settings → Money row next to
> Tax Summary; `ask.tsx`-style `planTier` gate → `PlusUpsellCard`),
> `HsaVaultSkeleton`, the tag/remove section on transaction detail (Plus +
> settled expense only, first attachment rides as evidence), the account
> tax-treatment chip picker, the `hsa` api namespace + `hsaVault` query
> key, and the new stable codes in `messages.ts` (`already_tagged`,
> `bad_transaction`, `bad_amount`, `bad_attachment`). Verified: mobile tsc
> clean, vitest 182/182, expo export ok. PDF reimbursement packet stays
> WEB-ONLY on purpose (authenticated binary — the tax-zip precedent);
> screen footnote points to web. Analytics are server-emitted by the REST
> routes — do NOT add client-side hsa events (double-count).
> Small follow-up: `GET /api/accounts` now returns `taxTreatment`
> (additive-optional) — the edit form currently starts the picker blank
> and only sends when touched (never clears silently); wire prefill from
> the field next time accounts.tsx is open.
> **FIRE plan deferral rationale:** the what-if panel is the go/no-go
> instrument for the Phase-C scenario engine (specs/financial-planning.md
> §What-if) — build the mobile plan screen ONCE after that decision. When
> picking it up: v1 = READ-ONLY summary (FI date, target progress,
> waterfall bars — needs a small new `/api/planning/summary` endpoint
> assembling what web's page.tsx composes server-side); editors stay web;
> `simulateTrajectory` is pure TS — lift it into `packages/shared`, don't
> re-implement. `plan_whatif_used` is already allowlisted on
> `POST /api/analytics/event` for when it lands.

> **2026-07-15 — iOS build 64 archived locally + submitted to TestFlight**
> (the first camera-capable binary — satisfies the ≥ 64 in-app camera gate
> below). Pre-archive fixes: `ios/Compound/Info.plist` had the generic Expo
> default camera/photo purpose strings (prebuild had not been re-run after
> the expo-image-picker plugin landed) — replaced with the branded receipt
> strings from app.json, and `NSMicrophoneUsageDescription` REMOVED (capture
> is images-only; app.json plugin now pins `microphonePermission: false` so
> a future prebuild keeps it stripped). buildNumber/versionCode 63 → 64.
> All mandatory pre-archive checks ran clean: node_modules matches lockfile
> (expo-image-picker 17.0.11, expo-font 14.0.12), ExpoImagePicker in
> Podfile.lock + Pods manifest, binary strings-check hit ExpoImagePicker (41)
> and ExpoFont (15) before submitting.

> **2026-07-15 — receipt camera capture is NATIVE-BUILD-gated (> build 63).**
> app.json now carries the expo-image-picker config plugin with camera +
> photo-library permission strings, but those only take effect in the NEXT
> NATIVE BUILD (iOS buildNumber > 63 / Android versionCode > 63 — the values
> current when the plugin entry landed). The transaction-detail "Take photo"
> option is version-gated in-app to builds ≥ 64 via
> `Application.nativeBuildVersion` (expo-application; expo-constants'
> `nativeBuildVersion` no longer exists in SDK 54); on older binaries the Add
> tile goes straight to the photo library as before. **EAS Update alone will
> NOT enable the camera** — the permission strings ride the native build, and
> shipping the JS without the gate would crash iOS on camera launch (missing
> NSCameraUsageDescription).

> **2026-07-11 iOS release incident (builds 59/60 crash-on-open → build 61
> fixed + submitted).** The iOS twin of the Android incident below, inverse
> mechanism: the `expo-font@~14.0.12` pin was committed 2026-07-10 12:19, but
> `npm install` was never re-run afterward — `node_modules` still physically
> held the mismatched `expo-font@57.0.0`, so the 10:53 `pod install` ran
> against it and SDK-54 autolinking silently linked **no ExpoFont pod at all**
> (zero `Podfile.lock` entries, no error). The 12:40 build-60 Metro bundle
> meanwhile included `@expo/vector-icons` → `requireNativeModule
> ("ExpoFontLoader")`. JS-requires-module + binary-lacks-module = throw at
> bundle eval on every cold start, pre-Sentry (no events), every iOS device —
> reported as "crashing on iPad". Diagnosed offline via `strings` on the
> archived binary: build 60 had ZERO expo-font symbols while ExpoAsset/
> ExpoHaptics/ExpoSecureStore were present (valid positive control), and the
> Hermes jsbundle referenced `ExpoFontLoader`. Fix (build 61, archived +
> submitted 2026-07-11): `npm ci` (lockfile was already right — installed tree
> wasn't) → `rm -rf node_modules/react-native/node_modules/react-native` →
> `pod install` (`ExpoFont (14.0.12)` now in Podfile.lock;
> `ExpoModulesProvider.swift` registers `FontLoaderModule`) → archive →
> PlistBuddy CFBundleVersion patch (archive again baked a stale "45") →
> export → `eas submit`. **Pre-archive checks now mandatory (also in
> mobile/CLAUDE.md build steps):** (1) installed `node_modules/expo-font`
> version === package-lock version (a committed pin proves nothing about the
> tree); (2) `grep ExpoFont ios/Podfile.lock` hits; (3) post-archive,
> `strings <app>/Compound | grep -ci expofont` > 0 before submitting.
> Android builds 59/60 were unaffected (they got the real pin at Gradle time).

> **2026-07-10 Android release incident (build 58 crash-on-open → build 59
> fixed + device-verified).** Two independent defects, both fallout from the
> same-day `@expo/vector-icons` addition; full gotcha write-ups are
> [local-android-build.md](local-android-build.md) gotchas 6–7:
> **(1) Boot crash.** vector-icons' loose peer dep pulled `expo-font@57.0.0`
> (SDK 57) into this SDK 54 tree; Gradle compiled its Kotlin against a newer
> `expo-modules-core` API and Play-installed build 58 died on every launch
> (`NoSuchMethodError ... FontLoaderModule`, pre-Sentry so no event). Fixed by
> pinning `expo-font@~14.0.12` as a direct dependency (`npx expo install
> expo-font` — also added the bare `expo-font` config plugin to app.json,
> inert until the next prebuild). The earlier claim below that vector-icons
> is "pure JS, no rebuild required" was true of the package itself but it
> smuggled this mismatched NATIVE module into the next native build.
> **(2) Blank tab-bar icons** (first post-fix launch): the expo-updates
> `createReleaseUpdatesResources` Gradle task had served a stale Jul-6
> `app.manifest` (27 png assets, no fonts) in every build since — the
> Ionicons .ttf was in `res/raw` but absent from the manifest, so expo-asset
> resolved an empty URI (`ExpoAsset.downloadAsync` Sentry error). Fixed by
> deleting the task's generated-assets output and rebuilding; manifest now
> lists all 15 icon fonts. **Build 59** (versionCode/buildNumber bumped 58→59)
> carries both fixes, was installed on the founder's Pixel via adb and
> verified: clean launch, tabs render, data loads. iOS TestFlight build 58
> predates vector-icons and is unaffected, but the NEXT iOS archive needs the
> pinned expo-font (already in package.json) + `pod install`.
> **(1)** `InlineAlert`'s `action` prop now takes `disabled` (dims + blocks
> presses); `bills.tsx`'s Undo passes `undoExclude.isPending`, restoring the
> double-submit guard lost in the UI pass. **(2)** Goal-contribute and
> debt-pay `onSuccess` haptics downgraded from Notification-Success to Light
> impact (matching their sibling edit/delete mutations) — the Success buzz is
> now exclusively `<Celebration>`'s, so a completing contribution/payment no
> longer double-buzzes. **(3)** `InlineAlert`'s `success` variant now uses
> `colors.successSurface` (parity with `Badge`); `info` still washes onto
> `colors.muted` — no info surface token exists yet.

> **2026-07-10 UI-consistency overhaul (presentation only — no behavior/API
> change).** Mirrors the same-day web pass (docs/architecture/05-web-app.md,
> app-overview.md). New shared primitives in `mobile/components/ui/`:
> `SegmentedControl` (equal-width joined toggle) vs. `Chip` (standalone
> rounded pill — same job, different shape), `SettingsRow` + `SettingsSection`
> (one file, both exports), `FAB`, `DismissButton` (✕ glyph with a
> guaranteed 44pt hit area — a prior hand-rolled copy was under
> `MIN_TOUCH_TARGET`), `InlineAlert` (warning/info/success/danger callout,
> optional text-link action), `SectionLabel` (the one canonical eyebrow
> rhythm); plus `mobile/components/layout/TabHeader.tsx` (tab-root header:
> title + optional center slot + right icon cluster, typography matched to
> the pushed-screen `Header` on purpose). `TabBar.tsx` now renders
> `@expo/vector-icons` **Ionicons** (filled/outline pair per tab) instead of
> emoji — `@expo/vector-icons` (`^15.0.3`) is a new **direct** `package.json`
> dependency (~~pure JS, no native code, so no rebuild is required for this
> alone~~ — WRONG in effect: its loose `expo-font` peer dep dragged a
> mismatched native module into the next Android build and crashed it on
> open; see the 2026-07-10 Android release incident entry at the top — but
> per mobile/CLAUDE.md, run `pod install` before the next iOS archive as
> routine hygiene after any `npm install`). Other in-screen
> glyphs (e.g. `TabHeader`'s bell/gear) are still emoji — the app has not
> fully moved off emoji glyphs.
>
> **Budget route restructure:** `mobile/app/(app)/budget.tsx` became a
> folder — `budget/_layout.tsx` (pins `initialRouteName: "index"` so the
> category screen never becomes the tab's stack root), `budget/index.tsx`
> (the list), and `budget/category/[id].tsx` — the category detail screen
> **promoted from the old `CategorySheet` bottom sheet** (a full screen
> crammed into a sheet): target editor, rollover toggle, Move Money,
> 6-month chart, recent transactions, and a newly-visible delete
> affordance. Both list and detail share the new
> `mobile/hooks/useBudgetMonthMutations.ts` (target save, rollover toggle,
> cover, archive) so cache logic can't drift between them. New
> `CategoryDetailSkeleton` mirrors the promoted screen.
>
> **Skeleton rebuilds:** `ClientDetailSkeleton`, `CoachDashboardSkeleton`,
> and `DashboardSkeleton` (all under `components/skeletons/screens/`) were
> rebuilt to mirror the restructured layouts below; `ClientCardSkeleton`
> (which lives directly under `components/skeletons/`, not `screens/` —
> it mirrors a reusable card, not a whole screen) took a `variant` prop
> mirroring `ClientCard`.
>
> **Home screen restructure:** merged hero card (was "previously two
> competing hero cards" per its own code comment) with the safe-to-spend
> headline + `ProgressArc`; a quick-links chip row sits directly under the
> hero (Ask/Goals/Debts/Bills/Forecast/Reports/Analytics/Subscriptions/Net
> Worth); further down (after the getting-started checklist and a few
> conditional banners — **not** immediately adjacent to the hero) a 3-tile
> stat row (Income/Saved/Net worth); and a "For you" horizontal carousel
> (`SectionLabel` "For you") holding `WeeklyPulse`/`RoundupCard`/
> `CoachTasksCard`/`HomeworkCard` plus `InsightCard`s — there is no separate
> "Insights" widget file; insights render through the existing
> `components/ui/InsightCard.tsx` primitive.
>
> **Coach restructure:** the Coach Dashboard tab (`(coach)/index.tsx`) is now
> session-prep-first — 3 stat cards, the onboarding checklist, and a capped
> (top-5, alert-sorted) "Needs attention" `ClientCard` list with a "View all
> clients →" link; it no longer renders search or the full roster (that's
> the Clients tab only). Client detail (`(coach)/clients/[id]/index.tsx`)
> groups low-priority cards (top categories, recent transactions, sponsored
> seat, workflows, exports) behind a "More" disclosure — implemented as a
> plain toggled `Card`, **not** the newly-added
> `components/coach/CollapsibleSection.tsx` (that component is web-only so
> far). `ClientCard`'s `compact` variant now shows only the single
> highest-priority status badge (reauth > method-changed >
> subscription-ended > household) instead of stacking all of them, and drops
> the method-summary rollup entirely (still shown in `expanded`). The
> sponsored-seat overage confirmation now uses `components/ui/ActionSheet.tsx`
> (a custom in-repo iOS-style action-sheet component, not a third-party lib).
> New `colors.successSurface` token (`constants/colors.ts`) backs `Badge`'s
> `success` variant so it reads as tinted rather than the neutral `muted`
> wash every other unstyled variant gets — ~~known gap: `InlineAlert.tsx`
> was not updated to match~~ (fixed same day, see the follow-up entry above).
>
> **Settings home** consolidated to 6 `SettingsSection`/`SettingsRow`
> sections: Account, Subscription, Money, Preferences, Security, Data &
> Legal.
>
> **Three review flags to track (not fixed in this pass):**
> 1. ~~**Bills undo lost its `isPending` affordance.**~~ Fixed same day
>    (see the follow-up entry above): `InlineAlert`'s action now takes
>    `disabled`, and bills.tsx passes `undoExclude.isPending`.
> 2. **Onboarding step-count seam (pre-existing, not introduced here, but
>    now more visible with the shared `FlowHeader`):** the pre-method
>    screens (`welcome`→1, `profile`→2, `connect-bank`→3, `method`→4) all
>    render `totalSteps={8}`, but every method-specific flow
>    (`envelope`/`zero-based`/`custom`/`pay-yourself-first` at
>    `TOTAL_STEPS=3`; `three-buckets`/`fifty-thirty-twenty` at
>    `TOTAL_STEPS=4`) restarts its own dots at `step=1` with its own local
>    total — the outer "8" never actually completes. Cosmetic only
>    (`FlowHeader` renders a fresh dot row either way); a true 1-of-8
>    throughline would need the method flows to know their position in the
>    outer sequence.
> 3. **Interest screen has no year stepper by design.** `interest.tsx`
>    renders the year as a plain-text label (`{d.year}`) — `GET
>    /api/interest` has no `year` query param (the server always computes
>    the current calendar year), unlike the `‹ year ›` control on
>    `taxes.tsx`. Documented inline in the screen's code; add the param
>    server-side first if a year stepper is ever wanted here.

> **2026-07-09 engagement Phase 0+1 (Progress surface, push priming, badge
> sync).** Contract: `specs/engagement-and-progress.md`. JS-only — no new
> native modules, shippable via EAS Update. What landed:
> **(1) Progress screen** `app/(app)/progress.tsx` (+ `ProgressSkeleton`,
> `Tabs.Screen` registered) reading `GET /api/progress`
> (`progressResponseSchema`, re-exported through `packages/shared/types/budget.ts`):
> score sparkline, tolerance-banded streaks (green weeks / months under
> budget — no-data pauses, never breaks), badge shelf (12-badge catalog,
> locked = greyed + earn condition), recent wins.
> **(2) Dashboard parity widgets** on `(app)/index.tsx`: `HealthScoreCard`
> (dial → /progress), `GettingStartedChecklist` (`GET/POST
> /api/getting-started` — items mirror web's DashboardBelowFold verbatim),
> `RoundupCard` (`GET /api/roundup`, applies via the existing
> `api.goals.contribute`, hides per-week via SecureStore Monday key).
> **(3) Push priming** — the OS permission dialog NO LONGER fires cold on
> first launch: `(app)/_layout` now registers silently only when already
> granted (`registerForPushNotificationsIfGranted`); `PushPrimingModal`
> (soft-ask: ≥2 sessions, undetermined permission, ≤2 asks, 14d between,
> state in SecureStore `mic-push-priming`) is the only path to the OS
> prompt, plus an enable/denied→Open Settings row atop
> `NotificationPreferencesScreen`. Coach zone `(coach)/_layout` does NOT
> have priming/badge-sync yet — known follow-up.
> **(4) App-icon badge sync** — `setBadgeCountAsync(unreadCount)` on
> unread-count change + foreground; fixes the stale badge that never
> cleared after in-app reads.
> **(5) Celebrations** — `components/ui/Celebration.tsx` (reanimated
> particle burst + success haptic, no new deps) plays once on goal
> completion / debt payoff transitions; debts also gained the missing
> `maybeRequestReview("debt_paid_off")` (parity with goals). ~~Minor known
> quirk: the completing contribution/payment double-haptics (mutation
> success + celebration)~~ — fixed 2026-07-10 (mutation haptics downgraded
> to Light impact; see that follow-up entry).
> `trackEvent("health_score_viewed")` fires on the Progress screen — the
> event was already in the server `CLIENT_EVENTS` allowlist.

> **2026-07-09 coach-facing brand tagline (no mobile change needed).**
> Web added a coach-audience tagline — *"Coach the habit. Compound the
> results."* (`copy.taglineCoach`, mirrored into `mobile/constants/copy.ts`) —
> shown on coach-RECIPIENT emails, the client-snapshot PDF, and the
> `/coaches*`/`/for-coaches` marketing footer. All of those are server-rendered
> or web-marketing surfaces; no mobile screen renders the brand tagline to
> coaches (the auth landing's `copy.tagline` is a pre-login mixed surface and
> deliberately keeps the customer tagline). If a mobile coach screen ever
> gains a brand tagline, use `copy.taglineCoach`.

> **2026-07-09 native store-review prompting (expo-store-review).**
> `lib/store-review.ts` `maybeRequestReview(trigger)` asks the OS for the
> native rating card at emotional-peak moments only: goal completed
> (`goals/[id]`), fresh weekly-win card on the dashboard (`WeeklyPulse`),
> monthly report closed with money saved (`reports/[month]`). Local gates
> (all must pass; fire-and-forget, never throws): ≥6th app session (cold
> starts counted by `recordAppSession()` in the root layout), once per 120
> days AND once per native app version (`Application.nativeApplicationVersion`),
> not within 10s of an error surface (`noteErrorShown()` — wired into
> `ErrorState` mounts + error-variant toasts in `Toast.tsx`), and
> `StoreReview.isAvailableAsync()`. State = one SecureStore JSON blob
> (`mic-store-review`); corrupt blobs fail CLOSED for prompting. Never
> triggered on launch/login/errors/paywall/settings — add new triggers only
> at positive moments. Tests: `__tests__/lib/store-review.test.ts`.
> **Needs a fresh native build (EAS or local archive)** — `expo-store-review`
> is a new native module (also added `expo-application` as a direct dep;
> it was already in the tree via expo-notifications, so no new native code
> from that one). **Server follow-up:** `review_prompted` is emitted via
> `trackEvent` but is NOT in `CLIENT_EVENTS`
> (app/api/analytics/event/route.ts) yet — events are dropped (400,
> swallowed) until that one-line allowlist addition ships.

> **2026-07-07 per-account MFA-enroll exemption (store-review account).**
> `deriveMfaState` (`stores/auth.ts`) now suppresses `mfaEnrollRequired` (never
> `mfaRequired`) when the session's `app_metadata.mfa_exempt === true` —
> service-role-stamped flag for the Apple/Google review account
> (`makeitcompound.relapsing380@passmail.net`), which cannot enroll TOTP.
> Web mirror is in `completePostAuth` (`lib/auth/post-login.ts`); spec:
> specs/auth-and-sessions.md §MFA. **Needs a native rebuild/EAS update to reach
> reviewers** — the store-submission binary must include this or the review
> account hits the forced-TOTP-enrollment wall at first login. The account also
> carries a manual comp Plus `subscriptions` row in prod (no Paddle), and needs
> a PASSWORD set (reviewers can't receive magic links).

> **2026-07-06 method onboarding skips the synced income step (web parity).**
> All four income-first method flows (`onboarding/pay-yourself-first.tsx`,
> `fifty-thirty-twenty.tsx`, `envelope.tsx`, `zero-based.tsx`) now auto-advance
> past the income step when `setupState.incomeSyncedFromProfile === true` and the
> resolved income is > 0 — mirroring the web flow (`PayYourselfFirstFlow.tsx`,
> which starts on step 2 when synced). Previously the income input rendered
> read-only (correct) but the flow still opened ON that step, so a user whose
> take-home is synced from their profile (esp. household-summed) could be stranded
> on a non-editable field — read-only field, and older builds disabled the forward
> button. **Needs an EAS rebuild to reach devices** (mobile TSX change).
> `custom.tsx` (income is step 2, template-gated) was left as-is — not a hard
> block there, deferred.

> Session 2 (2026-06-10) is documented in the **Session 2** section at the
> bottom; the Session-1 material below is preserved as written (still accurate
> except where the Session-2 section supersedes it).

> **2026-07-01 discussion-point sync + persistent bulk-dismiss:** the coach
> screens' 🔖 "discussion point" flags are no longer device-local — they sync
> via `hooks/useDiscussionPoints.ts` →
> `GET/PUT/DELETE /api/coach/clients/[id]/discussion-points` (migration 0115,
> compound-sessions; coach-private like notes, admin bypass refused). The web
> client dashboard renders them in `components/coach/DiscussionPointsCard`
> (Done / Clear all) AND can toggle them too — `DiscussionFlagButton` on the
> ClientView budget rows + transactions table, kept in sync with the card via
> `discussionPointsSync.ts`. Old device-local flags are NOT migrated (they were
> throwaway prep notes). Also: the transactions bulk-categorize banner's ✕
> (previously a NO-OP) now persists per merchant via
> `lib/suggestion-dismissals.ts` (SecureStore, capped 30, oldest evicted) and
> `lib/bulk-suggestion.ts` skips dismissed merchants so the next-best
> candidate surfaces. Spec: specs/coach-platform.md §Discussion points.

> **2026-07-01 coach-payments client view:** the client side of coach
> invoicing (v1 track-only, specs/coach-payments.md) is now on mobile:
> `components/OutstandingInvoiceBanner.tsx` (top of dashboard, not
> dismissible, fail-quiet) + `components/ClientInvoicesCard.tsx` (read-only
> list folded into `(app)/settings/subscription`), both on
> `api.invoices.list` / `queryKeys.myInvoices`. "Pay" opens the COACH's own
> external pay link via `WebBrowser` — store-safe, the app never collects
> money. `lib/push.ts` routes `coach_invoice` (type fallback + the
> `/app/settings/billing` actionUrl) to the subscription screen and puts it
> on the `coach-activity` Android channel (lockstep with the server map).
> Coach-side invoicing screens remain a deliberate web-only defer
> (web-parity-gaps.md).

> **2026-06-18 parity fixes (logos + MFA):**
> - **Plaid merchant logos** now render on transaction rows + the detail header
>   via `components/ui/MerchantAvatar` (expo-image, contain-fit, silent fallback
>   to the tinted category glyph). The wire `transaction.logoUrl` was already
>   present — the row just never read it.
> - **MFA is now enforced at login (production-only)**, matching the web mandate.
>   The old `(auth)/_layout` redirected ANY session to `(app)`, making the
>   challenge screen unreachable and silently skipping 2FA. `stores/auth.ts`
>   `deriveMfaState` now drives `mfaRequired` (challenge) + `mfaEnrollRequired`
>   (no factor). New mandatory-enrollment screen `(auth)/mfa-enroll.tsx`
>   (deep-link-first, recovery-code acknowledgement). Both gates
>   (`(auth)/_layout`, `(app)/_layout`) and both sign-in paths (magic link +
>   password) route through it. Detail: specs/auth-and-sessions.md §MFA.

Session 1 (2026-06-09) delivered the foundation: workspace + shared package,
design system, auth end-to-end, and placeholder screens at every route.
Sessions 2 and 3 build product screens on top — **import UI exclusively from
`components/ui`, types from `@compound/shared`, and call the API only through
`lib/api.ts`.**

> **Context for future sessions:** this is a greenfield rebuild. The previous
> mobile app (`apps/mobile/`, deleted 2026-06-09, recoverable from git history
> before commit `1bc4e8fa`'s working tree) is NOT the ancestor of this code,
> but its API audit produced `schemas/api/responses.ts` at the repo root —
> that file is still the live wire contract and the server still `satisfies`
> it. We re-export its types from `@compound/shared`.

---

## What exists after Session 1

- **Workspace layout (deliberately NOT npm workspaces):** `mobile/` has its
  own `node_modules` + lockfile (`cd mobile && npm install`), and depends on
  the shared package via `"@compound/shared": "file:../packages/shared"`.
  We tried npm workspaces first; hoisting put `nativewind` next to the web
  app's Tailwind **v4** and NativeWind hard-requires Tailwind **v3**
  ("NativeWind only supports Tailwind CSS v3" at Metro config load), and an
  npm `overrides` scope couldn't beat dedupe. Standalone install nests the
  right versions deterministically and leaves the web lockfile untouched.
  Metro still watches the repo root (`metro.config.cjs`) for the shared
  package's import of root `schemas/api/responses.ts`.
- **`packages/shared` (`@compound/shared`):** pure TS, consumed as source.
  - `types/` — re-exports the wire types from root `schemas/api/responses.ts`
    (single source of truth; zod erased via `import type`), plus hand-derived
    types for `/api/mobile/boot`, the coach directory, roles, subscription.
  - `schemas/` — client-side zod mirrors of server INPUT schemas (transaction
    list query/patch, budget PUT, coach message send, notification prefs).
    Each file names the server route it mirrors — keep in lockstep.
  - `utils/` — `formatCurrency`/`parseCurrency` (integer cents only),
    `formatDate`/`groupByDate`/`monthLabel`/`currentMonthKey` (local-date
    parsing — never `new Date("YYYY-MM-DD")`), `calcPercentUsed`/
    `getBudgetStatus` (75/100 thresholds). Tested via root jest
    (`npx jest packages/shared` — 20 tests).
- **Expo app (`mobile/`):** SDK 54, expo-router v6 (typed routes on),
  NativeWind v4 (Tailwind 3 config mirroring the web `@theme` brand tokens),
  Reanimated v4, React Query 5, Zustand 5.
- **Auth (fully working):** Welcome → Login (magic link) → Verify (deep link
  `compound://auth/verify` OR 6-digit email code — the magic-link template's
  `{{ .Token }}` entered on the verify screen via
  `verifyOtp({ email, token, type: "email" })`; this is the path when the
  email is read on another device or in the emulator) → optional MFA (6-cell
  TOTP, paste support, 5-failure 30s lockout). Session in `expo-secure-store`; auth gates in
  `(app)/_layout` and `(coach)/_layout`; coach gate decodes the JWT's
  top-level `role` claim (same claim `lib/middleware/auth.ts` checks).
- **Design system:** 16 components in `components/ui/` + `Screen`/`Header`/
  `TabBar`/`Placeholder` in `components/layout/`. TabBar hides itself when a
  tab's nested stack is past its index route.
- **Placeholders:** every route in the brief exists and renders
  "Built in Session N".

## Verification status (Session 1 exit)

- `tsc --noEmit`: 0 errors on both `packages/shared` and `mobile`.
- Root jest: 3 suites / 20 tests pass for shared utils (`npx jest packages/shared`).
- `expo export --platform ios` (full Metro bundle + Hermes bytecode): passes.
  Bundling is the canary for babel/NativeWind config drift — run it after
  any config or dependency change.
- Root web app: `tsconfig.json` excludes `mobile` + `packages`; eslint and
  jest configs ignore `mobile/**` (they ignored `apps/mobile` before).
  Root `package.json`/`package-lock.json` are byte-identical to before the
  rebuild — the web deploy pipeline is untouched.

---

## API endpoint inventory (verified against `app/api/` 2026-06-09)

Auth: every route resolves the caller via `lib/auth/api-user.ts` —
`Authorization: Bearer <supabase access token>` (verified by JWKS, ES256).
Errors: `{ error, code?, issues? }` from `lib/api-error.ts`; `code` slugs are
stable. **There is no `/api/auth/magic-link` route** — mobile requests magic
links client-side via `supabase.auth.signInWithOtp`.

**Mobile CAPTCHA (2026-06-23):** Supabase native CAPTCHA (Cloudflare Turnstile)
now gates the auth SDK calls, so mobile must send a token too. `components/auth/
Turnstile.tsx` renders the Turnstile widget in a WebView and bridges the token
to `signInWithOtp`/`signInWithPassword` (login) + the resend `signInWithOtp`
(verify) via `options.captchaToken`. `verifyOtp` (code + deep-link) is NOT
captcha-gated. Site key = `EXPO_PUBLIC_TURNSTILE_SITE_KEY` (set in eas.json
`production` env; UNSET on dev/local → widget skipped, "dev" sentinel, matching
the web behavior). The WebView origin (`baseUrl` = `EXPO_PUBLIC_API_URL`) must
be an allowlisted hostname on the Turnstile widget. **Requires a fresh native
build** (`react-native-webview` is a native module) — OTA can't ship it. Do NOT
flip the prod Supabase CAPTCHA toggle until that native build is in users'
hands, or prod mobile auth breaks. See the captcha-architecture memory.

Wrapped in `lib/api.ts` (all verified to exist):

| Area | Endpoints |
|---|---|
| Boot | GET `/api/mobile/boot` (launch snapshot: user/profile/subscription gate/unread), GET `/api/mobile/version` |
| Accounts | GET `/api/accounts`, PATCH `/api/accounts/[id]` |
| Plaid | POST `/api/plaid/link-token/create`, POST `/api/plaid/exchange`, POST `/api/plaid/items/[itemId]/disconnect`, POST `/api/plaid/refresh-balance` |
| Transactions | GET `/api/transactions` (cursor-paginated; q/from/to/account_id/category_id filters), PATCH `/api/transactions/[id]` (categoryId/notes/excludedFromRate) |
| Categories | GET `/api/categories` |
| Budget | GET `/api/budget?month=`, PUT `/api/budget` (bulk upsert `{items:[{categoryId,month,amountCents}]}`), POST `/api/budget/copy-last-month` |
| Goals | GET `/api/goals`, GET `/api/goals/[id]`, POST `/api/goals/[id]/contribute` |
| Debts | GET `/api/debts`, GET `/api/debts/[id]`, POST `/api/debts/[id]/pay` |
| Insights | GET `/api/insights/recurring`, GET `/api/wealth-building` |
| Reports | GET `/api/reports/monthly`, GET `/api/reports/monthly/[month]` (+ `/pdf`) |
| Notifications | GET `/api/notifications`, PATCH `/api/notifications/[id]`, GET+PATCH `/api/notifications/preferences` (PATCH is `.strict()` — no unknown keys) |
| Push | POST `/api/devices/register`, POST `/api/devices/unregister` (FCM/APNs native tokens) |
| Household | GET `/api/household` |
| Coach (client side) | GET `/api/coaches/directory` (subscriber-gated), GET+POST `/api/coach/messages`, POST `/api/coach/connect`, POST `/api/coach/disconnect` |
| Coach (coach side) | GET+POST `/api/coach/clients/[clientId]/messages`, GET `/api/coach/clients/[clientId]/session-brief`, `/snapshot-pdf`, `/compliance-export` |

Also available but unwrapped (add to `lib/api.ts` as screens need them):
`/api/transactions/export(-pdf)`, `/api/transaction-links`, `/api/budget/cover`,
`/api/budget/[id]` (DELETE), `/api/goals/[goalId]/roundup`, `/api/net-worth/*`,
`/api/health-score/*`, `/api/milestones`, `/api/wins/latest`, `/api/insights/latest`,
`/api/search`, `/api/ask`, `/api/profile`, `/api/profile/avatar`,
`/api/household/invite`, `/api/household/members`, `/api/invites/redeem`,
`/api/stripe/checkout`, `/api/stripe/portal`, `/api/billing/annual-upsell`,
`/api/onboarding/complete`, `/api/onboarding/sync-status`, `/api/onboarding/first-insight`,
`/api/account/delete`, `/api/account/export`, `/api/pay-schedule`, `/api/tax-summary`.

## Missing endpoints (Sessions 2/3 backend work)

The web renders these via Server Components / Server Actions — no REST mirror
exists yet:

1. **Coach client list + detail** — `GET /api/coach/clients`,
   `GET /api/coach/clients/[clientId]` (web: `app/(coach)/coach/clients/`).
   Needed for the coach tab. Gate with the same coach-role check the
   middleware uses.
2. **Coach session notes CRUD** — no `/api/coach/clients/[clientId]/notes`
   routes (only messages/session-brief exist). Needed for the notes screen.
3. **Dashboard aggregate** — there is no single `GET /api/dashboard`. Either
   compose from existing endpoints (accounts + transactions + budget +
   wealth-building) or add a mobile-shaped aggregate next to
   `/api/mobile/boot`. Mind the KV dashboard-agg cache contract
   (`lib/dashboard-agg-cache.ts`) if adding one.
4. **CSV export returning JSON** — `/api/transactions/export` streams a file;
   decide share-sheet handling (expo-sharing) rather than a `{csv}` JSON body.

When adding any of these: shapes go in root `schemas/api/responses.ts`
(server `satisfies`, shared re-exports `import type`), errors via `apiError()`,
copy from `lib/errors/messages.ts`, `track()` at the shared seam.

### Web changes explicitly deferred to Sessions 2/3 (parity rule, 2026-06-10)

Shipped on web in the competitive-matrix gap pass; mobile side deferred by
explicit instruction ("minus the mobile app"):

5. **Retirement holdings/projection screen** — `/app/retirement` was un-paused
   on web (holdings per investment account + 10/20/30-yr projection). No REST
   mirror for `upsertHolding`/`deleteHolding` aside from `app/api/funds/*`;
   verify those routes' shapes before building the screen.
6. **OFX/QFX (and CSV) transaction import** — web-only by design (file dialog +
   client-side parse in `app/(app)/app/transactions/CsvImport.tsx`;
   `importTransactions` is a Server Action with no REST mirror). Decide whether
   mobile imports at all or points users at web.
7. **Property/vehicle account subtypes** (migration 0082) — manual illiquid
   assets counted in net worth via `isAssetAccount` in `schemas/domain/account.ts`.
   Mobile `AccountCard` subtype labels + any mobile net-worth math must use the
   same helper (it's in the shared-schemas layer already).

## Architecture decisions (binding for Sessions 2/3)

- **Cents everywhere.** All money is integer cents end-to-end;
  `CurrencyInput`/`CurrencyDisplay`/utils all speak cents. Never floats.
- **Single API path.** Screens never call `fetch` — extend `lib/api.ts`,
  and add query keys to `constants/queryKeys.ts` (keys mirror resources;
  invalidate by prefix).
- **Types are re-exports, not copies.** If a response shape changes, change
  root `schemas/api/responses.ts` in the same commit as the route (existing
  repo rule) — shared/mobile pick it up automatically.
- **NativeWind for styling**; raw `style` objects only where classes can't
  express it (animations, dynamic colors). Brand tokens in
  `tailwind.config.js` + `constants/colors.ts` mirror `app/globals.css` —
  change all three together.
- **`Screen` wraps every screen**; placeholders are replaced in place
  (file paths/route names are final).
- **Toast for user-facing errors** — human copy, never `ApiError.message`
  passthrough for 5xx (`code` slugs may drive branching). 401s are not
  Sentry-reported (routine expiry); everything else non-OK is.
- **Boot flow:** after sign-in, `useCurrentUser()` (GET `/api/mobile/boot`)
  provides profile/subscription `gate` — Session 2's dashboard must honor
  `gate !== "allow"` with a paywall screen before rendering data.
- **Onboarding redirect** (boot's `profile.onboardingCompletedAt === null` →
  `/onboarding/welcome`) is NOT wired yet — Session 2, in `(app)/_layout`.

## Issues hit + resolutions

- **`babel-preset-expo` must be an explicit devDependency, PINNED to the SDK
  line (`~54.0.11`).** It doesn't hoist out of `expo`'s tree, and installing
  `latest` (v56) silently DROPS the class-private-fields transform — Metro
  bundles fine, then `hermesc` fails with "private properties are not
  supported" on react-native's own `DOMRectReadOnly`. After changing babel
  config/deps, bundle with `--clear` (stale transform cache reproduces the
  old error).
- **`metro.config.cjs`, not `.js`.** Metro's loader falls back to dynamic
  `import(rawWindowsPath)` when `require` of the config throws, which dies
  with `ERR_UNSUPPORTED_ESM_URL_SCHEME` and MASKS the real error. Debug with
  `node -e "require('./metro.config.cjs')"` to see the true failure.
- **PowerShell `>` corrupts binary git output** — `git cat-file blob … > f`
  re-encodes UTF-16 and doubles PNGs. Use `cmd /c "git cat-file … > f"`.
  (Assets in `mobile/assets/` were recovered byte-identical from git history.)
- **Reanimated v4 babel:** do NOT add `react-native-reanimated/plugin` —
  `babel-preset-expo` SDK 54 wires the worklets plugin; doubling it breaks
  the build. NativeWind needs `jsxImportSource: "nativewind"` on the preset.
- **NativeWind v4 uses Tailwind 3** — the mobile `tailwind.config.js` is
  Tailwind-3 syntax even though the web app is on Tailwind 4 CSS config.
- **No "Use Face ID instead" on the MFA screen** (brief deviation): a local
  biometric cannot satisfy a Supabase server-side TOTP challenge (aal2).
  Face ID belongs in an app-lock layer (Session 3, `hooks/useBiometrics.ts`
  is ready for it).
- **`q()` helper** takes `object` — TS interfaces lack index signatures, so a
  `Record<string,…>` parameter rejects typed param objects.
- **Coach-role gating** decodes the access token's top-level `role` claim
  (the server's custom claim), not `app_metadata` — display-only; the server
  re-verifies every request.

## Pre-device-testing checklist (not yet done)

- Create `mobile/.env` from `.env.example` (dev Supabase project values).
- Supabase dashboard: add `compound://auth/verify` to the auth redirect
  allowlist or magic links will 400.
- Configure Sentry org/project for `@sentry/react-native/expo` plugin
  (build-time warning otherwise; runtime is fine).
- `device_tokens` migration + `FCM_SERVICE_ACCOUNT_JSON` are prerequisites
  for push (Session 3).

---

# Session 2 (2026-06-10) — Consumer screens · Onboarding · Push

Every consumer screen in `app/(app)/` and the onboarding flow are now fully
built (no placeholders remain on the consumer side; the `(coach)` zone is
still all placeholders — Session 3). Verified at exit: `npx tsc --noEmit`
0 errors, `npx expo export --platform ios` full Hermes bundle passes, root
web `tsc` + full jest (2,425 tests) + eslint on changed files all green.

## Backend added this session (web repo)

| Endpoint | Notes |
|---|---|
| `GET /api/mobile/dashboard` | One-round-trip home aggregate: month totals (transfer-excluded, profile-timezone boundaries — mirrors the web dashboard hero math), top-5 categories (spend+budget), 5 recent transactions, accounts with server-computed `health` (`healthy`/`stale` >24h/`reauth`), `hasCoach`. Shape `mobileDashboardResponseSchema`. |
| `GET /api/budget` (extended) | Rows now carry `rolloverCents` + `spentCents` (same envelope math as web budget page / threshold-alerts: transfer-excluded, refunds netted, floored, income cats 0). Test updated. |
| `GET /api/coach/mine` | Connected coach or `{coach:null}`; directory-style privacy reduction. Shape `coachMineResponseSchema`. |
| `POST /api/analytics/event` | Client `track()` seam; explicit CLIENT_EVENTS allowlist (no forging billing/coach funnel events); stamps `surface:"mobile"`; 60/min/user. |
| `PATCH /api/profile` (extended) | Accepts `preferredTimezone` (Intl-validated); GET returns it. Drives month boundaries. |
| Stripe webhook | `invoice.payment_failed` now also fires `notify(subscription_payment_failed)` → bell + WS + **native push**, deduped per invoice. Plaid `ITEM_LOGIN_REQUIRED` already notified (no change needed). |

New wire types live in root `schemas/api/responses.ts`. **packages/shared was
frozen this session**, so `mobile/lib/api.ts` imports the two new types
directly via `import type { ... } from "../../schemas/api/responses"` —
fold these re-exports into `packages/shared/types/` when it next opens.

## Push notifications — what the brief said vs what shipped

The brief specified an Expo-push design (expo push tokens, `users` columns,
new register endpoint, queue consumer changes). **The repo already has a
complete FCM pipeline** (`device_tokens` table, `/api/devices/register`,
`notify()` → `lib/notifications/push.ts` FCM HTTP v1,
per-type preference gating), so per the running-code-precedence rule the
existing architecture was used instead — none of the brief's schema/queue
changes were needed:

- **Registration:** `lib/push.ts` `registerForPushNotifications()` —
  permission prompt → `Notifications.getDevicePushTokenAsync()` (NATIVE
  FCM/APNs token, not an Expo token) → `POST /api/devices/register`. Wired
  in `(app)/_layout` once per signed-in launch.
- **Firebase / FCM (2026-06-18):** the server sends every token via FCM HTTP v1,
  which needs an FCM **registration** token. Platform split:
  - **Android:** `getDevicePushTokenAsync()` already returns the FCM token, but
    Firebase must be initialized at boot or it throws "Default FirebaseApp is not
    initialized" at registration. Wired via `mobile/google-services.json` +
    `app.json` `android.googleServicesFile` (project `make-it-compound`, package
    `com.makeitcompound.app`).
  - **iOS:** `getDevicePushTokenAsync()` returns a raw APNs token, which FCM v1
    rejects (INVALID_ARGUMENT → server prunes the row). So iOS mints its FCM
    token via `@react-native-firebase/messaging` (`messaging().getToken()` in
    `lib/push.ts`, dynamically imported so it stays out of Expo Go / vitest).
    Wired via `mobile/GoogleService-Info.plist` + `app.json`
    `ios.googleServicesFile`; RN Firebase requires `expo-build-properties` →
    `ios.useFrameworks: "static"` (set in `app.json`). The `.p8` APNs auth key
    must be uploaded into the Firebase project's Cloud Messaging settings or iOS
    delivery fails.
    - **Static-frameworks build fix (2026-06-18) — Expo SDK 54 / RN 0.81:**
      under `useFrameworks: "static"` the RNFB pods compile as Clang framework
      modules but `#include` non-modular React-Core headers (`RCTConvert.h`,
      `RCTBridgeModule.h`, `RCTEventEmitter.h`). Two failures, in order:
      1. First EAS build failed with "include of non-modular header inside
         framework module 'RNFBApp.*'" (`-Werror
         -Wnon-modular-include-in-framework-module`).
      2. After adding `CLANG_ALLOW_NON_MODULAR_INCLUDES_IN_FRAMEWORK_MODULES =
         YES` (via the `plugins/withFirebaseNonModularHeaders.js` post_install
         hook), the warning was silenced but the build still failed deeper:
         "declaration of 'RCTPromiseRejectBlock' must be imported from module
         'RNFBApp.RNFBAppModule' before it is required" + an implicit-`int` /
         `expected ')'` parse cascade — the React typedefs were never
         *resolvable* as a module, only the warning was suppressed.
      **Real fix:** `expo-build-properties` → `ios.forceStaticLinking` listing
      EVERY RNFB pod in use (`["RNFBApp", "RNFBMessaging"]` in `app.json`). This
      statically links those pods so the modular-header requirement disappears
      (maintainer-validated for SDK 54/55: invertase/react-native-firebase#8657,
      expo/expo#39742; option present in expo-build-properties 1.0.10). **Add
      every new `@react-native-firebase/*` pod to this list** under RN 0.84+ /
      Expo's prebuilt-core system or the cascade returns. The
      `withFirebaseNonModularHeaders.js` CLANG hook is kept as harmless
      belt-and-suspenders for any other framework-module pods. Native-only —
      takes effect on a fresh prebuild/EAS build, not OTA.
    - **Sentry source-map upload needs an auth token (2026-06-18):** after the
      static-frameworks fix, the next iOS build failed at the very END — past
      pods, Metro bundle, and Hermes — with `sentry-cli error: Auth token is
      required for this request`. The `@sentry/react-native/expo` plugin runs a
      post-bundle source-map upload that needs `SENTRY_AUTH_TOKEN`; the EAS
      `production` env had a stale/invalid one (stored Secret, so not listed in
      the build log's loaded-vars line). Fixed by `eas env:update
      --variable-name SENTRY_AUTH_TOKEN --variable-environment production
      --value <token>` (Secret visibility can't be downgraded to Sensitive —
      update value only). Token = a Sentry auth token with `project:releases` +
      `org:read` for org/project `make-it-compound`. No `SENTRY_ALLOW_FAILURE`
      escape hatch is set (deliberately — a source-map upload failure should
      fail the build loudly so crash reports stay symbolicated); if a build ever
      needs to ship despite an upload hiccup, set `SENTRY_ALLOW_FAILURE=true`
      (plaintext) in the production env temporarily, then remove it. **The
      Android production build will hit the same token requirement** (the Sentry
      plugin runs there too) — the token is already in the shared `production`
      env, so no extra setup.
  - Both are **native changes** — effective only in a fresh dev/prod build (not
    OTA) — and **UNVERIFIED on-device**: the RN Firebase + static-frameworks iOS
    build hasn't been run yet. Server credential `FCM_SERVICE_ACCOUNT_JSON` (same
    project; its `project_id` is what the sender posts to) is set on all 4
    targets (main + consumer, prod + dev) as of 2026-06-18.
- **Deep links:** server `notify()` puts the web `actionUrl` in `data.url`;
  `routeForPushData()` maps web paths + notification types onto mobile
  routes. Tap handler (incl. cold-start via
  `getLastNotificationResponseAsync`) is in root `app/_layout.tsx`.
- **Foreground display (Android fix, 2026-06-17):** the server sends an FCM
  `notification` block, so the OS auto-displays pushes while backgrounded.
  Android silently DROPS a foreground notification-block push —
  `setNotificationHandler` is bypassed for it (expo/expo#11068), so it never
  reaches the tray while the app is open (iOS is unaffected). Fix is
  mobile-only (no server change): `presentForegroundPush()` in `lib/push.ts`,
  called from the root `addNotificationReceivedListener`, rebuilds the push as
  an immediate local notification on the per-type channel
  (`androidChannelForType`, kept in lockstep with the server map). The
  handler suppresses expo's own foreground attempt for an Android remote push
  to avoid an empty/duplicate entry; the re-presented copy is flagged
  (`__micForegroundPresented`) so it doesn't loop. Covered by
  `__tests__/lib/push-foreground.test.ts`.
- **Preferences:** the notifications settings screen drives the REAL
  server fields (`notificationPreferencesSchema`), not the brief's invented
  toggle list. PATCH is `.strict()` — never send unknown keys.

## Deliberate deviations from the Session-2 brief (carry into Session 3)

- **No victory-native.** v41 requires `@shopify/react-native-skia` (not
  installed). Dashboard arc = `components/ui/ProgressArc` (react-native-svg);
  budget 6-month chart = plain View bars. Swap to Skia charts only if a real
  need appears.
- **Budget drag-to-reorder: deferred.** No server ordering endpoint (the
  `categories.sort_order` column exists but no REST surface writes it).
  List is sorted over-budget-first / %-spent-desc instead.
- **Category "delete" = archive** (`PATCH /api/categories/[id]
  {archived:true}`) — full deletes aren't exposed by the server; matches web.
- **Transactions filter chips are single-select** (server supports one
  `category_id`); "AND logic across category chips" doesn't apply to
  one-category-per-transaction data.
- **Coach tab:** "Message coach" opens the real in-app thread
  (`/api/coach/messages`) in a bottom sheet instead of email/SMS — the
  platform has first-class messaging. "Last session summary" was NOT built:
  no client-visible session-note endpoint exists (session notes are
  coach-side). If wanted, that's a Session-3 backend+screen item.
- **Onboarding:** budget step uses the server-seeded categories (top 5
  expense kinds) with keyword-suggested editable targets — there is no
  `suggested-categories` endpoint and Plaid's initial sync is async anyway.
  Bulk save = existing `PUT /api/budget`. Completion = existing
  `POST /api/onboarding/complete`, which REQUIRES `acceptedTerms:true` the
  first time → the welcome step has a Terms/Privacy checkbox (don't remove
  it; completion 400s without recorded acceptance).
- **Onboarding profile step (2026-06-18):** flow is now welcome → **profile**
  → connect-bank → method → complete. `mobile/app/onboarding/profile.tsx`
  mirrors the web wizard's "Tell Us About Yourself" step — name (required),
  household size, monthly income (→ PATCH /api/profile), plus the biggest-
  money-stress + emergency-fund survey (→ POST /api/onboarding/answers, only
  when both are answered, matching web). Survey options live in
  `@compound/shared` `onboarding.ts`. This closed a parity gap where mobile
  never collected name/household/survey and never wrote `onboarding_answers`.
- **Account deletion:** typed-DELETE confirm screen calls
  `POST /api/account/delete`; the route is step-up gated (`mic-mfa-step`)
  which mobile can't satisfy yet → on 403 the screen routes users to the web
  settings page. Mobile step-up flow is an open Session-3+ item.
- **Subscription gate:** `(app)/_layout` enforces boot's `gate` with a Paywall
  screen and redirects `onboardingCompletedAt === null` users to
  `/onboarding/welcome`. **(Updated 2026-06-24)** the Paywall is now store-safe
  / login-only — no in-app checkout or portal link; it points users to
  makeitcompound.com as plain text (Apple 3.1.1/Google Play Billing; mobile has
  no native IAP and no billing API surface). The subscription settings screen
  is likewise read-only.

## New deps (npx expo install): `expo-web-browser`,
`@react-native-community/datetimepicker`, `expo-file-system` (new File/Paths
API used for CSV export + expo-sharing).

## Gotchas hit this session

- **react-native-plaid-link-sdk 12.x is double-broken in packaging:**
  (1) `"types": "dist/index.d.ts"` doesn't exist — real file is
  `dist/src/index.d.ts`; fixed with a tsconfig `paths` alias. (2) Metro
  resolves the package into compiled `dist/` where the
  `*NativeComponent.js` files fail the codegen babel check ("Could not find
  component config for native component") at 97% of the bundle; fixed with a
  `resolveRequest` alias in `metro.config.cjs` pinning the bare import to
  `src/index.ts`. Both fixes are annotated inline — don't remove on SDK bump
  without re-running `expo export`.
- **`expo lint` is broken** (root eslint config ignores `mobile/**`, and
  mobile has no own flat config) — pre-existing from Session 1. Quality
  gates used instead: tsc strict, expo export, manual `console.log`/`any`
  sweeps (all clean). Session 3 should add `mobile/eslint.config.js`.
- **Month params:** server budget month key is `YYYY-MM-01` (full date).
  `currentMonthKey()` returns `YYYY-MM` — always append `-01`. (The
  `packages/shared/schemas/budget.ts` zod mirror says `YYYY-MM` and is WRONG
  vs the server; couldn't fix this session because shared is frozen — fix in
  Session 3.)
- **Amount display convention:** wire `amountCents` is positive-for-spend
  (Plaid). `TransactionRow`/detail render `-amountCents` with `colorCoded`
  so debits read red-negative, credits green-positive.

## Session 3 backlog (beyond the original Session-3 brief)

1. ~~Coach-zone screens + coach REST mirrors~~ — DONE in Session 3.
2. App-lock layer enforcing the biometric setting
   (`hooks/useBiometricLock.ts` stores the flag; nothing enforces it yet).
3. ~~Mobile eslint config~~ — added 2026-06-10 (`mobile/eslint.config.js`,
   flat config wrapping `eslint-config-expo/flat`; `npm run lint` works now);
   ~~mobile test suite~~ — vitest suite added in Session 3.
4. ~~Fold re-exports + budget month-key fix into `packages/shared`~~ — DONE.
5. Client-visible "last session summary" (needs new endpoint) if product
   wants it.
6. Mobile step-up auth for destructive actions (account delete).

---

# Session 3 (2026-06-10) — Coach zone · Gap features · Tests · Store docs

The mobile build is COMPLETE: no placeholders remain anywhere. Verified at
exit: mobile `npx tsc --noEmit` 0 errors, `npx vitest run` 46/46,
`npx expo export --platform ios` full Hermes bundle, `packages/shared` tsc
clean, root web tsc + jest + eslint on changed files green.

## Backend added this session (web repo)

All new routes use `apiError()`, log to `coach_access_log` where coach data
is read, and have shapes in root `schemas/api/responses.ts` (now re-exported
through `packages/shared` — the Session-2 direct-import workaround in
`lib/api.ts` was removed).

| Endpoint | Notes |
|---|---|
| `GET /api/coach/clients` | Roster + health via `lib/coach/roster.ts` (mirrors the web coach dashboard math; D1-param-safe chunking at 10 clients/query group). Adds coach-private `lastSessionAt` per client + `sessionsThisWeek`. `nextCursor` reserved (always null — single page). |
| `GET /api/coach/clients/[clientId]` | Roster row + latest-note preview. REAL connection only — admin bypass 404s (would otherwise leak note previews). |
| `GET /api/coach/clients/[clientId]/budget` | Read-only; same `lib/budget/envelopes.ts` math/shape as `GET /api/budget`, scoped through the CLIENT's household. |
| `GET /api/coach/clients/[clientId]/transactions` | Read-only; same params/cursor/FTS as `GET /api/transactions` with subject = client. |
| `GET /api/coach/clients/[clientId]/categories` | The CLIENT's categories (client-household-scoped, active only; shape = `/api/categories`). Added in the post-build audit: category ids are PER-USER, so the coach screens' original `api.categories.list` lookups could never resolve client names — budget rows/transactions would all have shown "Category"/"Uncategorized", and the transaction filter chips filtered by coach-owned ids that match nothing. All three coach client screens now use this mirror. |
| `GET/POST .../notes`, `PATCH/DELETE .../notes/[noteId]` | Session-notes CRUD via the same `lib/coach/session-notes` helpers as the web actions (encryption, audit, 20k limit). Admin bypass refused for read AND write. |
| `POST /api/coach/invites` | Single email invite; same `createCoachInvitation` + email as the web action. Stable codes: `client_limit_reached` / `no_active_coach_subscription` / `invite_email_failed`. |
| `GET /api/insights/spending` | Deterministic anomaly cards (category ±30% & ≥$50 vs 3-mo avg; merchant charge ≥3× avg), max 5, household-scoped, 6h KV cache (TTL-only). |
| `GET /api/net-worth/snapshot` | Latest two monthly snapshots for the dashboard trend (POST already existed). |
| `GET /api/budget` (extended) | Rows now also carry `previousMonthSpentCents`; envelope math extracted to `lib/budget/envelopes.ts` (shared with the coach mirror). Jest test updated. |

## Coach screens built

`(coach)/index` (roster dashboard: 3 stat cards, alert banner, search,
invite FAB+sheet), `clients/index` (expanded cards), `clients/[id]/index`
(header + this-month summary + top categories + recent txns + quick actions
+ last-note preview + message sheet), `clients/[id]/budget` (read-only +
local 🔖 discussion flags), `clients/[id]/transactions` (read-only, detail
bottom sheet + local "Add to discussion"), `clients/[id]/notes` (list,
templates, composer sheet, optimistic create/edit/delete), `settings/*`
(display name, shared notifications screen, web link for practice mgmt).
New components: `ClientCard`, `NoteCard`, `InsightCard`, `TrendChip`;
`components/NotificationPreferencesScreen.tsx` extracted so consumer + coach
routes share it.

## Gap features

- **Dashboard:** spending-insights rail (hidden when empty), net-worth quick
  stat (assets − credit/loan balances from the dashboard accounts) with
  vs-last-month trend; a snapshot is POSTed once per app launch.
- **Budget:** `TrendChip` MoM indicator on every full `CategoryCard`
  (red up / green down / muted ≈same; hidden without prior-month data).
- Verified done from Session 2: txn search + date range, CSV export via
  share sheet, coach directory.

## Deliberate deviations from the Session-3 brief

- **Session-note "type" + "AI summary":** the server schema has no `type`
  column. Type badge = leading markdown heading convention (shared in
  `@compound/shared` `noteTemplates.ts` since 2026-06-11, used by web too;
  `constants/noteTemplates.ts` re-exports it); no "AI summarized" badge. Adding real
  columns is a future product call. (2026-06-11 update: a lazy read-only
  note summary endpoint now exists — see the note-summary entry at the
  bottom of this doc — but still no stored column.)
- **No client email on coach screens:** the platform never exposes client
  emails over the API (same reason `/api/household` returns empty emails) —
  "Message" opens the in-app coach↔client thread instead of email/SMS.
- **Client-list pagination:** server returns the whole roster (plan-capped);
  `useInfiniteQuery` wiring is pointless until `nextCursor` is real.
- **Insights endpoint is `/api/insights/spending`** (not the brief's
  `/api/app/insights`) — consistent with the existing `/api/insights/*`
  namespace; deterministic, not AI (the AI card stays `/api/insights/latest`).
- **Budget drag-to-reorder: still deferred** (no `sort_order` REST surface;
  mobile sorts over-budget-first by design) — tracked in web-parity-gaps.
- **Tests are vitest** per the brief, scoped to `mobile/` only (root stays
  jest); `@testing-library/react-native` NOT installed until component tests
  begin. The brief's `isQuietHours` test is replaced by `routeForPushData`
  (send/no-send decisions are server-side; quiet hours were later removed
  entirely, 2026-07-07).
- **PrivacyInfo.xcprivacy:** authoritative copy lives in `app.json >
  ios.privacyManifests` (CNG: `expo prebuild` regenerates `ios/`); the file
  at `ios/PrivacyInfo.xcprivacy` is the human-readable reference. Keep both
  in lockstep. The lone file does not flip workflow detection (no
  xcodeproj/Podfile) — `expo export` verified green with it present.

## Still open after Session 3

See `docs/web-parity-gaps.md` for the full prioritized inventory. Top items:
mobile step-up auth, budget cover sheet, goals/debts screens, session-brief
card on the coach client dashboard, notification center, component/E2E tests.
(Mobile eslint config: closed 2026-06-10 — `mobile/eslint.config.js`.)

---

# Post-audit hardening pass (2026-06-10, same day)

A production-readiness audit after Session 3 found one functional defect and
three launch blockers; all four are now fixed:

1. **Client-categories defect** — coach screens resolved category names from
   the COACH's own `/api/categories`, but category ids are per-user, so every
   client budget row showed "Category" and transactions "Uncategorized" (and
   the filter chips filtered by ids that match nothing). Fixed with
   `GET /api/coach/clients/[clientId]/categories` (client-household-scoped,
   access-gated/logged, admin bypass 404) wired into all three coach client
   screens.
2. **Legal re-acceptance** (compliance) — the bearer path never re-prompted
   on a Terms/Privacy version bump. Boot now returns `staleLegalDocs`
   (same `getStaleLegalDocs` rule as the web middleware); the durable write
   was extracted to `lib/legal/reaccept-write.ts` (web action + new
   `POST /api/legal/reaccept` both call it); mobile blocks with
   `components/LegalReacceptScreen.tsx` in BOTH the (app) and (coach)
   layouts. Jest route test: `__tests__/app/api/legal-reaccept.test.ts`.
3. **Min-version kill switch** — `components/UpdateGate.tsx` in the root
   layout calls `GET /api/mobile/version?platform=&version=` on launch +
   foreground (throttled 15 min), renders a blocking update screen on
   `blocked` and an outage screen on `maintenance`. FAIL-OPEN: a failed
   check never blocks. (The stale `MobileVersionResponse` shared type was
   also fixed to match what the route actually returns.)
4. **Biometric app-lock** — `components/AppLock.tsx` (root layout) enforces
   the Face ID toggle: opaque cover before the flag resolves (no data
   flash), auto-prompt on cold start, re-lock on background→foreground,
   sign-out fallback so a dead sensor can't brick the account. Same
   SecureStore key as `useBiometricLock`.

Also added: `mobile/eas.json` (development/preview/production build profiles,
remote app-version source, per-profile `EXPO_PUBLIC_API_URL`/`ENV`; Supabase
EXPO_PUBLIC_* values are expected as EAS project env vars). Gate order in the
root layout: `UpdateGate > AppLock > Stack` — the kill switch wins over
everything; the lock covers product data.

---

## Session 4 — web-parity build-out (2026-06-10, evening)

Goal: close every parity gap that was "missing screen over an existing API."
All built screens follow the new-screen checklist (shared types → queryKeys +
api.* → Screen wrapper → skeleton/error/empty states → pull-to-refresh →
44pt targets).

**New screens (all registered as no-tab `Tabs.Screen`s under `(app)`; the
custom TabBar skips unknown names):**

- `(app)/goals/` — list (progress bars, on-track/behind badges from the
  server projection) + `[id]` detail (contributions ledger, contribute /
  withdraw bottom sheet → `POST /api/goals/[id]/contribute`, integer cents,
  negative = withdrawal). Goal/debt CREATE stays web (noted in parity gaps).
- `(app)/debts/` — list (total-debt header, payoff-strategy label, APR) +
  `[id]` detail (payments ledger, log-payment sheet → `POST
  /api/debts/[id]/pay`).
- `(app)/reports/` — list + `[month]` reader (headline, health-score delta,
  in/out/saved, safe-to-spend, biggest win, top categories, goal progress,
  coach insight, next-month preview) + **Share PDF** via `lib/share-pdf.ts`
  (expo-file-system `File.downloadFileAsync` with the Bearer header —
  fetch() can't hand a binary to expo-sharing). `hasPdf` from the list
  response gates the button. `trackEvent("report_viewed")`.
- `(app)/net-worth.tsx` — 12-month history bars (plain Views, no chart lib —
  consistent with the no-Skia decision), assets/debts split from live
  account balances, milestone banner (`GET /api/milestones/net-worth`,
  dismiss via `DELETE ?key=`). History comes from the NEW `?history=N`
  param on `GET /api/net-worth/snapshot` (server change in the same pass;
  additive optional `history` key, web's lean read unchanged).
- `(app)/notifications.tsx` — feed over `GET /api/notifications`, optimistic
  mark-read, tap routes via the existing `routeForPushData` mapping.
  Dashboard header gained a bell with the boot `unreadCount` badge.
- `(app)/subscriptions.tsx` — recurring merchants over
  `/api/insights/recurring` with price-change + possibly-cancelled badges
  and a normalized monthly total.

**Existing screens extended:**

- **Budget** — rollover/carryover now called out in three places (summary
  header total, category-card line, category-sheet envelope math line), and
  a **cover sheet** ("Move money into this envelope" in the category sheet):
  source-category picker showing remaining-per-envelope, amount, `POST
  /api/budget/cover`. The stable error codes
  (`same_category|missing_from|missing_to|insufficient`) were already mapped
  in `lib/errors/messages.ts`.
- **Transactions** — "＋" next to search opens a manual-create sheet
  (description, amount via CurrencyInput, expense/income toggle, date
  picker, account chips, CategoryPickerSheet, notes → `POST
  /api/transactions`; amount crosses the wire as a decimal STRING per the
  server contract, `isIncome` picks the sign).
- **Coach client dashboard** — `components/SessionBriefCard.tsx`: AI
  pre-session brief (top insight, days since last session, 3 conversation
  starters; expandable category alerts / goals / recent wins; ↻ refresh =
  `?refresh=1`, rate-limited server-side). Fails quiet — the brief is an
  enhancement, never a blocker.
- **Dashboard** — quick-links rail (Goals / Debts / Reports / Subscriptions /
  Net worth) under the stat grid; net-worth stat card now navigates to the
  net-worth screen.

**Shared/server changes in the same pass:**

- `GET /api/net-worth/snapshot` learned `?history=N` (1–24, clamped);
  `netWorthSnapshotsResponseSchema` gained the optional `history` array.
- `sessionBriefSchema`/`sessionBriefResponseSchema` added to
  `schemas/api/responses.ts` (mirrors `Brief` in
  `lib/coach/session-brief.ts`) and re-exported through `@compound/shared`.
- `lib/api.ts` new methods: `transactions.create`, `budget.cover`,
  `milestones.netWorth/dismissNetWorth`, `reports.pdfUrl`,
  `coach.getSessionBrief`, `netWorth.snapshots(historyMonths?)`; typed
  bodies for `goals.contribute` / `debts.pay` (integer cents).

**Gotcha for future sessions:** `npx expo export` regenerates
`.expo/types/router.d.ts` only partially/unreliably for NEW route files
(it emitted unnormalized `/goals/index` + literal `[id]` entries, which
fails typed-route checks). A brief `npx expo start` (then kill it) does the
full typegen — run that after adding routes, before `npx tsc --noEmit`.

Verification run clean 2026-06-10: `npx tsc --noEmit` (mobile + root),
`npx vitest run` (48/48), `npx expo export --platform ios`,
`npx jest packages/shared` (20/20).

---

## Session 5 — full parity pass (2026-06-10, late evening)

Goal: close EVERY remaining buildable gap; web-parity-gaps.md now lists only
deliberate non-goals. New native deps (require a fresh dev build):
`expo-image-picker`, `expo-clipboard`.

**New consumer screens:** `(app)/bills.tsx` (recurring bills + income over
the NEW `GET /api/bills`; cadence labels match web — `frequencyDays` 7/14/15
wins over `frequencyMonths`, also added to `/api/insights/recurring` +
`recurringMerchantSchema` as optional passthrough), `(app)/forecast.tsx`
(12-week projection over the NEW `GET /api/forecast` — the page's ~250-line
computation moved to `lib/forecast-build.ts`, shared by page + route),
`(app)/analytics.tsx` (cash-flow trend from reports list + category
breakdown from budget rows), `(app)/taxes.tsx` (`/api/tax-summary` with year
pager), `(app)/calculator.tsx` (pure client compound-interest projector),
`(app)/ask.tsx` (AI `/api/ask` chat — Workers-AI classify→answer pipeline
since 2026-06-11, response is `{ answer: string }` only), `(app)/settings/
pay-schedule.tsx` (GET/PUT/DELETE `/api/pay-schedule`), `(app)/settings/
mfa.tsx` (TOTP enroll via supabase-js enroll→challenge→verify, otpauth deep
link + copyable secret, unenroll, recovery codes status/regenerate).

**Extended:** goals/debts gained create/edit/delete (`GoalFormSheet` /
`DebtFormSheet`; debt edit reads APR/min-payment from the cached LIST row —
the lean detail response omits them) + merchant auto-apply rules
(`LinkRuleSheet` → `POST /api/transaction-links`); dashboard gained
`WeeklyPulse` (insights/latest + wins/latest, optimistic dismiss synced
server-side) + `CoachTasksCard` (client side of action items + proposals)
+ a 9-item quick-links rail; settings/household gained invite/remove
(owner-gated); settings/profile gained avatar upload (`expo-image-picker` →
multipart `POST /api/profile/avatar` — route migrated from cookie-only
`createClient` to `getApiUser` so bearer works); settings/security rebuilt
(session list `GET /api/sessions`, per-row revoke, revoke-others, MFA link);
settings index gained full-archive export (json/csv, step-up) + Money rows;
coach client dashboard gained `CoachWorkflows` (action items / proposals /
cadence) + snapshot/compliance PDF exports; coach layout gained the
lapsed-subscription banner (boot's new `coachSubscription` field).

**Step-up auth (the P1 platform item):**
- Server: `verifyAccessTokenString` now surfaces `amr`; `POST
  /api/auth/step-up` checks the freshest `totp` amr timestamp (≤5 min) and
  mints a user-bound HMAC token (same secret family as the `mic-mfa-step`
  cookie); `requireRecentMfa` accepts an optional `userId` and honors the
  `x-mic-step-up` header as an equal proof. New gated mirrors: `POST
  /api/account/export`, `DELETE /api/sessions/[id]`, `POST
  /api/sessions/revoke-others`, `GET|POST /api/auth/recovery-codes`.
  `getApiCallerSid()` (lib/auth/api-user) reads the bearer token's
  session_id for current-session detection.
- Mobile: `lib/step-up.ts` (`ensureStepUp` pre-mints from a fresh login
  TOTP; `verifyStepUp(code)` runs challengeAndVerify then mints) +
  `lib/step-up-state.ts` (memory-only token; `lib/api.ts` attaches the
  header; cleared on sign-out) + `components/StepUpSheet.tsx`. Account
  deletion now completes IN-APP (the route-to-web fallback is gone).

**Coach workflow mirrors (were Server-Action-only):** coach side `GET/POST
…/action-items`, `PATCH/DELETE …/action-items/[itemId]`, `GET/POST
…/goal-proposals`, `DELETE …/goal-proposals/[proposalId]`, `GET/PUT
…/cadence` (all assertCoachAccess, admin-bypass refused); client side
`GET /api/action-items`, `PATCH /api/action-items/[id]`, `GET
/api/goal-proposals`, `POST /api/goal-proposals/[id]` (`{decision}` —
accept claims-then-inserts the goals row exactly like the web action;
409 `already_decided`).

**Realtime:** `hooks/useRealtime.ts` — NotificationHub DO socket (token via
`GET /api/notifications/token`, which already accepted bearer), foreground-
only (AppState teardown), exponential backoff, maps `invalidate {tables}`
onto query keys + notification events onto the list/badge. Mounted in the
consumer layout when `gate === "allow"`.

Verification clean 2026-06-10 ~20:00: mobile `tsc --noEmit` + `vitest run`
(48/48) + `expo export`; root `tsc --noEmit` + `jest packages/shared`
(20/20) + root jest over touched areas (159/159) + eslint on all new files.

**Deploy note:** all the new/changed server routes (bills, forecast,
step-up, sessions, recovery-codes, account/export, action-items,
goal-proposals, cadence, boot coachSubscription, avatar bearer auth,
net-worth history, recurring frequencyDays) need a deploy before the
corresponding mobile screens work against dev/prod.

### Session-5 addendum: budget rollover toggle (2026-06-10)

The web's `toggleBudgetRollover` had no mobile path. Closed by: (1)
`lib/budget/envelopes.ts` now SELECTs + returns the budgets row `id` and
`rollover` flag (`budgetRowSchema` gained both — the optimistic upsert row in
mobile budget.tsx uses a `pending-` placeholder id, and the toggle is hidden
until the real id lands); (2) NEW `PATCH /api/budget/[id]` `{rollover}` —
the same household-scoped UPDATE as the web action; (3) the mobile category
sheet gained a "Roll over unspent budget" switch (optimistic, toast on
flip). Needs the server deploy like the rest of Session 5.

### Session-5 addendum: categories/rules/accounts parity pass (2026-06-10, late)

Closed the remaining "where it makes sense" parity gaps:

- **Category colors now reach mobile.** Root cause of "every category looks
  the same": `GET /api/categories` (and the coach client-categories mirror)
  never SELECTed `color`. Both now return it; `categorySchema` gained
  `color: string | null`. Mobile renders it as a tinted glyph tile in
  `TransactionRow` (new `categoryColor` prop), `CategoryCard` (new optional
  `color` on `BudgetCategoryView`), and `CategoryPickerSheet` — wired on
  dashboard, transactions, budget, and both coach screens.
- **Categories manager** at `mobile/app/(app)/settings/categories.tsx`
  (settings → Money → Categories): list active/archived, add/edit
  (name/type/flow-role/icon/color — same presets + system-kind passthrough
  rules as the web manager), archive/restore. `POST /api/categories` now
  accepts `color`; `PATCH /api/categories/[categoryId]` now accepts `kind`
  (flow-role still forces transfer; `is_income` kept in lockstep) and
  `?includeArchived=1` on GET feeds the manager (`api.categories.listAll`).
- **Rules screen** at `mobile/app/(app)/settings/rules.tsx` backed by NEW
  REST mirrors `GET/POST /api/category-rules`,
  `DELETE /api/category-rules/[ruleId]`, `POST /api/category-rules/apply`.
  Create/delete SQL + validation shared with the Server Actions via
  `lib/mutations/category-rules.ts`; the apply engine was EXTRACTED to
  `lib/categories/apply-rules.ts` (same matchRule as sync; now chunks the
  IN(...) update at ≤90 binds). GET returns each rule annotated with the
  rule-conflicts analysis (`smart`/`fires`/`issues[]`).
- **Dashboard accounts section removed** — accounts live on their tab; the
  dashboard now shows only a tappable "reconnect needed" banner when any
  account health is `reauth`. (Net-worth math still reads
  `dashboard.accounts` — the wire shape is unchanged.)
- **Accounts screen rebuilt** (`mobile/app/(app)/accounts.tsx`): grouped by
  institution like web's "Bank" lens (manual accounts last) with per-group
  balance (liabilities subtract), sync stamp, reconnect CTA and per-bank
  disconnect; rows open an edit sheet — full edit + delete for manual
  accounts (NEW `api.accounts.create/delete`; balance sign via an
  "I owe this" toggle since `CurrencyInput` is magnitude-only), rename-only
  for Plaid rows (next sync would overwrite anything else). `AccountCard` is
  now unused by app screens (still exported from `components/ui`).
- **Typed-routes gotcha:** `expo export` did NOT regenerate
  `.expo/types/router.d.ts` for the new settings screens on Windows — only
  `expo start` does. If tsc rejects a `router.push` to a brand-new route,
  briefly start the dev server to regenerate.

Needs a server deploy (categories color/kind, category-rules routes) before
the new screens work against dev/prod.

---

## Boot-failure hardening + brand icon (2026-06-11)

- **Offline cold start no longer blanks to black.** Both `(app)/_layout.tsx`
  and `(coach)/_layout.tsx` used to handle only boot `isLoading`, then fall
  through with `gate=null`/`profile=null` and mount the tab navigator — which
  bypassed the subscription wall AND bottomed out in a blank/black screen when
  the child screens' own queries also failed (the exact symptom seen when the
  emulator had no network). `useCurrentUser` now exposes
  `isBootError` (`query.isError && data === undefined` — never walls a user who
  already has a cached snapshot), and both layouts render the new
  `components/BootErrorScreen.tsx` (offline-aware copy via `useNetwork`, "Try
  again" → `refetch`, sign-out escape hatch) on it.
- **App icon + splash now use the WEB FAVICON** (the green-circle growth-bars
  mark, `app/icon.jpg` / `app/favicon.ico`), replacing the old "C-with-arrow"
  placeholder. `mobile/assets/{icon.png,adaptive-icon.png,splash.png}` were
  regenerated from `app/icon.jpg` (white knocked out to transparent so the
  bars sit on the cream `#FAF8F4` splash/adaptive background; iOS `icon.png`
  kept opaque-white to match the favicon exactly). `notification-icon.png` was
  left alone (Android requires a white monochrome silhouette — different
  constraint). **These are NATIVE assets — a Metro JS reload won't show them;
  rebuild the dev client (`npx expo run:android` / prebuild / EAS) to see the
  new icon + splash.** The BootErrorScreen fix, being JS, ships on a reload.

Verified 2026-06-11: mobile `tsc --noEmit` 0 errors, `vitest run` 48/48,
`expo export --platform ios` green (new icon bundled).

---

# Session 6 (2026-06-11) — Full audit + fixes + live user reports

A maximum-effort audit of the whole mobile app (math, parity, platform
behavior, design tokens, perf) plus three live user reports closed in the
same pass. **Full findings + fixes: [audit-report.md](audit-report.md).**

Highlights:

- **Math bugs fixed:** budget target editors pre-filled the envelope
  (target + rollover) and compounded the rollover into the target on save;
  bills month total understated weekly bills ~4× and counted quarterly
  bills in off months (now shares the web calendar's occurrence projection
  via NEW `packages/shared/utils/bills.ts` — unit-tested); subscriptions
  rows showed per-charge amounts as "/mo"; `-$0.00` negative-zero;
  ordinal "21th"; "Yesterday" DST edge.
- **Android date pickers:** inline `<DateTimePicker>` is a one-shot dialog
  on Android — every site now uses NEW `components/ui/DateField` (iOS
  compact inline / Android imperative `DateTimePickerAndroid.open`).
  **Never render the picker inline again.**
- **User reports closed:** (1) recurring overrides — NEW
  `POST /api/recurring/overrides` (exclude / clear / set_frequency; same
  lib/recurring-overrides helpers as the web Server Actions +
  invalidateRecurringCaches) + `components/RecurringOverrideSheet.tsx` on
  bills + subscriptions row taps, with post-exclude Undo banner;
  (2) accounts "Synced X ago" now reads `plaid_items.last_synced_at` (NEW
  `lastSyncedAt` on `GET /api/accounts`) matching web, not
  `balanceUpdatedAt`; (3) Safe-to-Spend hero on the mobile dashboard —
  `GET /api/mobile/dashboard` returns OPTIONAL `safeToSpendCents` /
  `safePerDayCents` (web hero formula: income − spend − upcoming bills −
  computeEarmarked goal earmarks); the card hides when absent so an
  undeployed server can't render NaN.
- **Other:** `GET /api/bills` rows gained `lastDate`/`anchorMonth`/
  `expectedCents`; "Uncategorized" filter chips (consumer + coach client
  transactions); all raw hexes replaced with new `constants/colors.ts`
  tokens (`onPrimary`, `warningSurface`, `dangerSurface`, `backdrop`,
  `shadow`, `ripple`, `categoryFallback` — the category color presets in
  settings/categories.tsx are sanctioned data values); `TransactionRow`/
  `CategoryCard` memoized with a stable renderItem on the transactions
  list; net-worth snapshot launch guard keyed per user; goal dates
  formatted.

**Deploy note:** the recurring-overrides route, bills fields, accounts
`lastSyncedAt`, and dashboard safe-to-spend fields need a server deploy to
both envs before the corresponding mobile UI lights up (each degrades
gracefully until then).

Verified 2026-06-11 (session 6): mobile `tsc --noEmit` 0 errors +
`vitest run` 48/48 + `expo export --platform ios`; root `tsc --noEmit` +
`jest packages/shared` (34/34) + `jest __tests__/app/api` (358 passed).

### Brand asset swap (2026-06-11, /logo rollout)

All icons/logos/favicons now come from the new `/logo` brand kit (see
`logo/BRAND.md`):

- **Web:** `public/icon-192.png` / `icon-512.png` / `icon-512-maskable.png` /
  `og-image.png` replaced; `app/icon.jpg` + `app/apple-icon.jpg` replaced by
  `app/icon.svg` (icon-simple) + `app/apple-icon.png` (180px touch icon);
  `app/favicon.ico` regenerated as a real 16/32/48 PNG-ICO from
  icon-simple.svg (the kit's .ico was a 6-byte placeholder). Header, Footer,
  auth/not-found/thank-you logo bars, PortalSidebar (light+dark variants,
  collapsed mark) and AdminSidebar (reversed on dark) now render
  `public/logo-horizontal[-reversed].svg` / `icon-simple.svg` instead of the
  text lockup. SVG `<Image>`s carry `unoptimized` (no `dangerouslyAllowSVG`
  in next.config).
- **Mobile (NATIVE assets — rebuild the dev client to see them):**
  `assets/icon.png` + `adaptive-icon.png` rasterized at 1024 from
  `app-icon-maskable.svg` (full-bleed; iOS applies its own corner mask);
  `splash.png` = the full mark at 512 centered on a 1024 transparent canvas
  (cream splash bg from app.json); `notification-icon.png` = white
  silhouette of icon-simple at 96 (Android monochrome requirement).

---

# Session 7 (2026-06-11) — Brand-sheet rebrand + mobile dark mode

The finalized brand sheet (`/logo/brand-sheet.html`, published at
`/public/brand/brand-sheet.html`) was applied to every surface. Canonical
tokens live in `packages/shared/brand.ts` (mirror of web `lib/brand.ts`):
Evergreen #0E5A41, Pine #1C8A64, Gold #D9952B→Gold-Light #F2BD55, Mint
#5FC79B, Ink #11281F, Sage #5B7567, Paper #FBFAF4, Off-white #F4FAF6, plus a
deep-evergreen dark scale (dark-900…dark-100). Old palette (green #085041,
gold #F2A93C/#EF9F27, cream #FAF8F4, black #1A1A18) is gone repo-wide.

Mobile changes:

- **`constants/colors.ts` is now theme-DYNAMIC** — same export names, but
  `colors.x` resolves against the active theme via getters. Never snapshot
  `colors.x` into a module-level constant. `colorsLight` / `colorsDark` are
  also exported (dark = deep-evergreen surfaces, pine/mint primaries).
- **Dark mode shipped:** NEW `contexts/ThemeContext.tsx` (ThemeProvider wraps
  the root layout; System default / Light / Dark, persisted in secure-store
  `mic-theme-mode`). The NativeWind semantic classes (`bg-background`,
  `bg-surface`, `text-foreground`, `border-border`, …) are var()-backed
  (tailwind.config.js + global.css :root defaults) and flip live via
  NativeWind `vars()`. **Opacity modifiers don't work on var()-backed tokens**
  (`bg-warning/15` renders nothing) — use a token like `warningSurface`
  (that's why Badge washes are style props). StatusBar + Input
  `keyboardAppearance` follow the theme. Settings → Appearance has the
  System/Light/Dark segmented picker.
- `app.json` splash/adaptive backgrounds → #FBFAF4; notification accent →
  #0E5A41. Category presets re-pointed (#085041→#0E5A41, #10b981→#1C8A64,
  #f97316→#9C6210), mirrored on web.
- Known gap: the three direct `<TextInput>` sites (auth OTP cells ×2, coach
  note editor) don't pass `keyboardAppearance` — keyboard may stay light
  there when the in-app theme overrides the system theme. Cosmetic only.
- Not visually verified on a device/emulator this session — JS-only change
  (Metro reload shows it), but give light/dark a pass on the emulator next
  session.

Verified 2026-06-11: mobile `tsc --noEmit` 0 errors, `vitest run` 48/48,
`expo export --platform ios` green; web `tsc` 0 errors, jest 2448 passed
(1 old-palette assertion updated), `next build` green, lint 0 errors.

---

## Skeleton-loader overhaul (2026-06-11)

Loading states were converged on both platforms (see the new "Skeleton
Loaders" section in root `CLAUDE.md` — that is the convention to follow):

- `mobile/components/ui/Skeleton.tsx` upgraded: 1.8s opacity pulse (matches
  the web `animate-pulse` override), `delay` prop for the 80ms/row stagger,
  full a11y hiding, plus `SkeletonText/Heading/Amount/Avatar/ProgressBar/
  Badge` wrappers mirroring the web primitive names.
- NEW `mobile/components/skeletons/` — shared row/card skeletons matched to
  the real components' dimensions (TransactionRow 60pt, ClientCard, NoteCard,
  AccountCard, CategoryCard full/compact, StatCard) + `screens/` with one
  named wireframe per screen (Dashboard, Budget, Transactions(+Detail),
  Accounts, CoachTab, Settings, CoachDashboard, ClientList, ClientDetail,
  SessionNotesList, and parameterized CardList/ChartReport/ListDetail/Form
  for the long-tail screens). `SkeletonScreen` carries the single
  `accessibilityRole="progressbar"` + "Loading" label.
- Every screen's `isLoading` branch now renders its named skeleton; the old
  inline per-screen skeleton functions and generic gray blocks were removed.
  `SkeletonRow` is a deprecated alias for `TransactionRowSkeleton`.
- Remaining `ActivityIndicator`s: FlashList pagination footers (sanctioned)
  and `Button`'s in-button spinner only.

---

# Session 8 (2026-06-11) — Dark-mode palette pivot: deep evergreen → near-neutral ink

Dark mode surfaces moved off the all-green deep-evergreen scale onto a
near-neutral INK scale (faint green undertone). Dark mode is no longer green
walls: surfaces are ink, and pine/mint/gold pop on them as accents.

- **`packages/shared/brand.ts`** — NEW `ink950…ink300` primitives (page
  `ink900 #0E1512`, cards `ink800 #151F1B`, sheets `ink750 #1A2520`, inputs/
  skeleton/tracks `ink700 #1F2C27`, focused `ink650`, disabled `ink400`) +
  `pineDeep #1A8560` + `dangerOnInk #F28B82`. `darkTokens` rewritten on the
  ink scale: borders = low-alpha white (8%/7%/5% — structure without more
  green), text `#F0F2F1` warm near-white family, mint = interactive/links/
  success/tab-active, gold-light = warning (equal accent partner), tab bar bg
  = page (no floating shelf), header = card. The deep-evergreen `dark` scale
  REMAINS for decorative brand surfaces (gradients/heroes). **`darkTokens`
  divergence from `lib/brand.ts` / `app/globals.css` was resolved 2026-06-11**
  — the web portal adopted the ink scale the same day;
  `packages/shared/brand.ts` is the canonical token source (exact-mirror rule
  enforced by `packages/shared/__tests__/brand-sync.test.ts` in root jest).
- **`constants/colors.ts`** — `colorsDark.muted` now maps to
  `darkTokens.bgSkeleton` (ink700), deliberately LIGHTER than the card so
  skeletons/ProgressArc tracks/washes stay visible on cards (bgSecondary
  `#111A16` is darker than the card and would vanish).
- **Contrast (WCAG, computed):** textPrimary 16.5/15.0 (page/card),
  textSecondary 7.0, textTertiary 3.5 (captions, ≥3:1), mint-on-card 8.1,
  gold-on-card 9.8, error-on-card 7.1. Primary button fill is `pineDeep`
  because white on flat pine is 4.31 (fail) → 4.60 (pass).
- **System chrome:** NEW `expo-navigation-bar` dep — Android nav-bar button
  style follows the theme (edge-to-edge: only button style is settable).
  Splash gains a dark variant (`#0E1512`) via the expo-splash-screen plugin
  in app.json (light splash unchanged `#FBFAF4`). The Session-7 known gap is
  closed: the auth OTP cells (verify + mfa) and the coach note editor now
  pass `keyboardAppearance={resolved}`.
- **`mobile/tailwind.config.js`** — `ink-950…300` scale added; `dark-*`
  re-documented as decorative-only. Semantic var()-backed classes unchanged
  (they flip via ThemeProvider, so every screen picked up the pivot with no
  per-screen edits — zero hardcoded hexes existed in app/ or components/).
- NEW `mobile/CLAUDE.md` — dark-mode conventions + verified contrast table.
- Not visually verified on a device this session — token-level change
  (Metro reload shows it); give light/dark an emulator pass next session.

### Session-note AI summary (2026-06-11)

NEW `GET /api/coach/clients/[clientId]/notes/[noteId]/summary` — Workers AI
(`AI_MODELS.summarize`, gemma-4-26b-a4b-it) recap of one session note for its
owning coach (admin bypass refused; 24h KV cache per coach+note; `summary:
null` = "no summary", never an error). `api.coach.getNoteSummary(clientId,
noteId)` is wired (`NoteSummaryResponse` via `@compound/shared`).
**Mobile UI deferred:** web renders a Summary callout above the most recent
note on the notes page; the matching callout on the mobile coach
notes screen is a follow-up — render `SkeletonText` while loading and
nothing when `summary` is null, mirroring the web behavior.

### Budget methods / Plan Ahead — Sprint 1 (2026-06-11)

Budget methods shipped on web + REST (spec: `specs/budget-methods.md`;
migration 0083: `budget_setup` / `fixed_bills` / `sinking_funds` in core).
The entire surface is REST-first — no Server Actions — so mobile consumes
the same routes when built:

- Consumer setup flow: `GET/POST /api/onboarding/fixed-bills`,
  `GET /api/onboarding/daytoday-average`, `POST /api/onboarding/daytoday-budget`,
  `POST /api/onboarding/sinking-funds`, `GET/POST /api/onboarding/summary`,
  `POST /api/onboarding/three-buckets/complete` (NOT `/api/onboarding/complete`,
  which is account onboarding).
- Coach: `GET /api/coach/clients/[clientId]/budget-setup`,
  `POST .../nudge` (KV 72h limit; `{ sent:false, reason:'rate_limited' }`),
  `POST .../session-prep` (503 `ai_unavailable` on AI failure → show retry).
- `GET /api/coach/clients` now carries an OPTIONAL `budgetSummary` per
  client (`clientBudgetSummarySchema`) — optional by the backward-compat
  rule, so existing app builds are unaffected.
- Wire types are all in `schemas/api/responses.ts` (re-exported via
  `@compound/shared`): `DetectedFixedBillsResponse`,
  `DaytodayAverageResponse`, `OnboardingSummaryResponse`,
  `ClientBudgetSummaryResponse`, `ClientBudgetSetupResponse`,
  `SetupNudgeResponse`, `SessionPrepResponse`.

**Mobile UI deferred (follow-up):** (1) the 5-screen Plan Ahead setup flow
(mirror `app/(app)/app/onboarding/three-buckets/PlanAheadFlow.tsx`); (2) coach
client-card extensions — setup status badge, three-bucket bar (teal fixed /
amber day-to-day / coral sinking — method-specific palette), inline plan
detail, setup nudge button, session-prep sheet. UI copy must stay
methodology-neutral; never render the phrase "Plan Ahead Method".

### Budget methods — Sprint 2: coach methodology + zero-based (2026-06-11)

Sprint 2 shipped on web + REST (spec: `specs/budget-methods.md`; migrations
0084 core + 0085 sessions). Again REST-first — mobile consumes the same
routes when built:

- Method picker: `GET/POST /api/onboarding/method`
  (`MethodPickerResponse`; POST codes: `method_unavailable`,
  `method_locked`, `already_complete`).
- Zero-based setup: `POST /api/onboarding/zero-based/income`,
  `GET/POST /api/onboarding/zero-based/categories` (stable code
  `income_mismatch` when assigned ≠ income; `income_missing`),
  `POST /api/onboarding/zero-based/complete`.
- Zero-based dashboard: `GET /api/zero-based/summary`
  (`ZeroBasedSummaryResponse`; the GET runs the lazy AI mapping pass —
  `?map=0` skips it), `POST /api/zero-based/mappings` (manual assign).
- Coach: `GET/POST /api/coach/settings/methodology`
  (`CoachMethodologySettingsResponse`),
  `POST /api/coach/clients/[clientId]/budget-method`
  (`{ budgetMethod, forceReset? }` → `ClientBudgetMethodUpdateResponse`).
  Roster `budgetSummary` gains an optional `zeroBased` sub-object
  (`ClientZeroBasedSummaryResponse`); the budget-setup detail gains
  `zeroBased` + `methodOverride` (both optional → old builds unaffected).
- Zero-based availability is the KV flag
  `flag:budget_methodology_zero_based` (server-side; clients just see the
  filtered `availableMethods` / `available` booleans — never hardcode the
  method list).

**Mobile UI deferred (follow-up):** method picker screen, 4-screen
zero-based setup flow (mirror
`app/(app)/app/onboarding/zero-based/ZeroBasedFlow.tsx`), zero-based
dashboard section (mirror
`components/dashboard/zero-based/ZeroBasedDashboard.tsx` — semantic
emerald/amber/rose progress colors, NOT the three-bucket palette), coach
methodology settings screen, and the per-client method editor in the coach
client panel. Also deferred on BOTH platforms: drag-based reassignment of
dollars between zero-based categories mid-month (web shows data + manual
transaction mapping only; category budgets are currently editable only by
redoing setup).

### Budget methods — Sprint 3: 50/30/20 + method-aware AI (2026-06-11)

Sprint 3 shipped on web + REST (spec: `specs/budget-methods.md` +
`specs/ai-features.md`; migration 0086 core). REST-first again — mobile
consumes the same routes when built:

- 50/30/20 setup: `POST /api/onboarding/fifty-thirty-twenty/income`,
  `POST .../percentages` (INTEGER pcts summing to exactly 100; stable code
  `percentages_invalid`), `GET/POST .../categories`
  (`FiftyThirtyTwentySetupStateResponse`; GET = resume incl. percentages),
  `POST .../complete` (codes `income_missing`, `percentages_invalid`).
- 50/30/20 dashboard: `GET /api/fifty-thirty-twenty/summary`
  (`FiftyThirtyTwentySummaryResponse`; runs the lazy AI bucket-mapping pass,
  `?map=0` skips), `POST /api/fifty-thirty-twenty/mappings`
  (`{ transactionId, bucket, categoryId? }`; code `category_not_found`).
  Dollar targets are server-derived from income × pct — never compute or
  cache them client-side from stale data.
- Coach: roster `budgetSummary` gains optional `fiftyThirtyTwenty`
  (`ClientFiftyThirtyTwentySummaryResponse` — target/actual pcts +
  `mostOffTargetBucket`); the budget-setup detail gains an optional
  `fiftyThirtyTwenty` sub-object; `SessionPrepResponse` gains optional
  `method` (render as a badge on the session-prep sheet — CLAUDE.md rule:
  AI-summary UI always shows the framing method).
- Availability is the KV flag `flag:budget_methodology_fifty_thirty_twenty`
  (server-side; clients read the filtered `availableMethods`).

**Mobile UI deferred (follow-up):** 5-screen 50/30/20 setup flow (mirror
`app/(app)/app/onboarding/fifty-thirty-twenty/FiftyThirtyTwentyFlow.tsx` —
slider redistribution math is shared-able from
`lib/budget-methods/fifty-thirty-twenty/percentages.ts` if lifted to
`@compound/shared`), 50/30/20 dashboard section (mirror
`components/dashboard/fifty-thirty-twenty/FiftyThirtyTwentyDashboard.tsx`),
coach client-card mini rings, and the session-prep method badge.

### Budget methods — Sprint 4: custom coach-defined method (2026-06-11)

Sprint 4 shipped on web + REST (spec: `specs/budget-methods.md`; migration
0087 core). REST-first again — mobile consumes the same routes when built:

- Coach template builder: `GET/POST /api/coach/settings/methodology/custom`
  (`CoachCustomTemplateResponse`; POST returns non-blocking `warnings`;
  stable codes `duplicate_bucket_names`, `percentage_sum_exceeded`,
  `target_value_invalid`, `method_unavailable`). Bucket ids MUST round-trip
  on edit (id-stable saves keep mappings/targets attached).
- Custom setup: `GET /api/onboarding/custom/template`
  (`CustomSetupStateResponse`; 409 `no_coach_template` when no coach/active
  template), `POST /api/onboarding/custom/income`,
  `POST /api/onboarding/custom/complete` (`{ targets: [{bucketId,
  targetValueCents}] }`; codes `income_missing`, `targets_invalid`,
  `allocation_mismatch`, `no_coach_template`).
- Custom dashboard: `GET /api/custom/summary` (`CustomSummaryResponse`;
  lazy AI pass, `?map=0` skips; bucket colors are server-resolved — render
  the `colorRamp` key with the design-system ramp map, never hex),
  `POST /api/custom/mappings` (`{ transactionId, bucketId }`; codes
  `setup_not_found`, `bucket_not_found`).
- Coach: roster `budgetSummary` gains optional `custom`
  (`ClientCustomSummaryResponse` — template name, over/under counts,
  `mostOffTargetBucket`, top-3 buckets); budget-setup detail gains an
  optional `custom` sub-object (full snapshot buckets — feeds the override
  editor); `POST /api/coach/clients/[clientId]/custom-template-override`
  (full template body; kicks off 30-day recategorization + client email).
- Availability: KV flag `flag:budget_methodology_custom` AND the client's
  coach having an active template — clients just read the picker's
  `available` booleans (the server folds both gates in).

**Mobile UI deferred (follow-up):** coach custom template builder screen,
5-screen custom setup flow (mirror
`app/(app)/app/onboarding/custom/CustomFlow.tsx`), custom dashboard section
(mirror `components/dashboard/custom/CustomDashboard.tsx` — adaptive 2-3 /
4-6 / 7+ bucket layouts), coach client-card custom mini-chips, and the
per-client template override editor.

### Budget methods — Sprint 5: customer-initiated method change (2026-06-11)

Sprint 5 shipped on web + REST (spec: `specs/budget-methods.md`; migration
0088 core). **The budget-method KV rollout flags referenced in the Sprint
2–4 notes above are GONE** — all four methods are live; the picker's
`available` boolean now reflects only custom's coach-template gate.
REST-first again — mobile consumes the same routes when built:

- Settings card: `GET /api/budget-method` (`BudgetMethodSettingsResponse` —
  current method + display copy, `setupCompletedAt`, `allowClientChoice`,
  `coachName`). `allowClientChoice` false → render the coach-managed
  message, no change UI.
- Change: `POST /api/budget-method/change` (`{ budgetMethod }` →
  `BudgetMethodChangeResponse`; stable codes `coach_controls_method` (403),
  `same_method`, `method_unavailable`). Follow `redirectTo`: the
  restore-offer screen when `hasPriorSetupForNewMethod`, else the method's
  onboarding flow. Mid-change the active setup has `completed_at = NULL` —
  dashboards must render a "Setup in progress / Continue setup" state.
- Restore: `POST /api/budget-method/restore` (`{ archivedSetupId, force? }` →
  `BudgetMethodRestoreResponse` incl. the `gapStart`/`gapEnd` review range;
  stable codes `not_found`, `not_restorable` (403 — coach resets are never
  client-restorable), `method_mismatch`, `already_complete`, plus Gap 11's
  409 `stale_buckets` for custom restores — coach-removed bucket names ride
  in `issues`; show a warning and re-POST with `force: true` on "Restore
  anyway").
- Gap 11 (2026-06-11): `GET /api/custom/summary` gains optional
  `staleBucketCount` (render an informational divergence banner when > 0 —
  never block the dashboard); the coach template POST can return 409
  `buckets_in_use` (per-bucket client counts in `issues`; confirm and
  re-POST with `acknowledge_removals: true`).
- Coach: roster clients gain optional `methodChangedAt` (non-null while the
  "method changed — review recommended" banner is undismissed);
  `POST /api/coach/clients/[clientId]/acknowledge-method-change` dismisses.

**Mobile UI deferred (follow-up):** the Budget method settings card + change
flow (mirror `app/(app)/app/settings/budget-method/`), the restore-offer
screen (mirror `app/(app)/app/onboarding/[method]/restore-offer/`), the
dashboard setup-in-progress card + gap-review hint, and the coach
client-card method-changed banner — all bundled with the still-deferred
budget-method screens from Sprints 2–4.

### Budget methods — existing-user migration (2026-06-11)

Pre-Sprint-1 users (no `budget_setup` row) shipped on web + REST (spec:
`specs/budget-methods.md` "Existing-user migration"; migration 0089 core —
`profiles.setup_prompted_at` + `setup_completed_migration`). Web's `/app`
dashboard redirects them once to a `/app/welcome-back` interstitial, then to
the method picker. REST-first: `POST /api/budget-method/initialize`
(`{ budgetMethod }` → `BudgetMethodInitializeResponse { setupId, redirectTo }`;
same stable codes as `POST /api/onboarding/method`: `method_unavailable`,
`method_locked`, `already_complete`) creates the setup row and is audited
separately from new-user onboarding.

**Mobile UI deferred (follow-up):** the welcome-back interstitial + the
no-setup dashboard redirect — bundled with the still-deferred budget-method
screens above. When the mobile dashboard ships, mirror the guard: no active
setup row → the interstitial (once) → the picker.

### Budget methods — Gaps 8 + 9: custom lock reasons + method-scoped semantic search (2026-06-11)

Shipped on web + REST (specs: `specs/budget-methods.md` Gap 8/9 bullets +
`specs/ai-features.md`). REST-first, mobile-ready:

- `GET /api/onboarding/method` method cards now carry
  `unavailableReason: 'requires_coach' | 'no_coach_template' | null`
  (`.optional()` — older builds degrade to a generic locked card). The mobile
  method picker (itself still deferred, Sprint 2 above) must render the
  locked custom card non-selectable with the matching copy and MUST NOT rely
  on UI alone — the select/initialize/change POST guards are server-side.
- `POST /api/app/transactions/search` `{ query, limit? }` →
  `TransactionSearchResponse` (typed in `schemas/api/responses.ts`):
  semantic search scoped to the caller's resolved budget method with an
  unmapped-row fallback; results carry `bucketOrCategory` + `budgetMethod`
  for the method pill. Coach mirror:
  `POST /api/coach/clients/[clientId]/transactions/search` (client-method
  scoped, admin bypass refused, `account` always null).

**Mobile UI deferred (follow-up):** a "smart matches" affordance on the
transactions screen + the coach client-transactions search — render the
`bucketOrCategory` pill on hits; bundle with the deferred budget-method
screens.

### Gap 10 — coach post-approval onboarding checklist (web shipped 2026-06-11)

Web `/coach` now renders a DB-backed first-run checklist for newly approved
coaches (`coach_onboarding_progress`, migration 0091): confirm methodology /
create custom template (custom coaches only) / invite first client / write
first session note. Steps auto-complete server-side; dismissible forever.
REST surface (live, coach/admin-gated):

- `GET /api/coach/onboarding/progress` → `CoachOnboardingProgressResponse`
  (`schemas/api/responses.ts`): snake_case step flags + `completed_at` +
  `should_show` + `custom_step_applicable`. Coaches approved pre-0091 are
  backfilled as completed on first read — `should_show` false.
- `POST /api/coach/onboarding/dismiss` → `{ dismissed: true }` (idempotent).
- The methodology-settings REST GET/POST already mark the "confirm your
  methodology" step server-side — no client work needed for step completion.

**Mobile UI deferred (follow-up):** the checklist card on the coach dashboard
screen (render when `should_show`, hide step 2 unless
`custom_step_applicable`, dismiss button → POST dismiss) + the "Ready to
bring on your first client?" empty state on the coach clients list. The
application-form methodology questions are web-only by nature (coaches apply
at the marketing site `/coaches/apply`).


### Gap 2 — household / spouse shared budget (shipped 2026-06-11)

A household shares ONE budget: a member with no active budget_setup of their
own follows the OWNER's budget ("partner view") — resolved server-side by
getBudgetView (lib/budget-methods/household.ts), so every REST surface
mobile already consumes is household-correct with no client work: the
method summaries (/api/zero-based/summary, /api/fifty-thirty-twenty/summary,
/api/custom/summary), GET /api/budget-method (new optional fields
isSharedBudget + sharedBudgetOwnerName), and the mapping POSTs (mappings a
partner writes persist under the owner's user_id). Method-defining writes
(method change/restore/initialize, all onboarding writes) return 403
owner_only for partners — branch on the stable code.

Mobile shipped now:
- api.household.leave() → POST /api/household/leave (owner gets 400
  owner_cannot_leave); Leave-household flow + owner-only invite button on
  settings/household.tsx.
- CoachClientResponse.household { hasPartner, partnerName } (optional) →
  "Household" badge on ClientCard.

**Mobile UI deferred (follow-up, bundle with the budget-method screens):**
the "Viewing [owner]'s budget" banner on the dashboard (web shows it on
/app; mobile needs the budget-method screens first), and the managed-by-owner
message on the future budget-method settings card (read isSharedBudget /
sharedBudgetOwnerName from GET /api/budget-method).


### Gap 5 — cancellation / churn / reactivation (shipped 2026-06-11)

Subscription cancellation now stamps `budget_setup.cancelled_at` (data
preserved, restorable for 12 months), soft-pauses the coach connection
(`coach_connections.inactive_at`), and reactivation un-cancels it all —
lifecycle in `lib/billing/cancellation-lifecycle.ts`, driven entirely by the
Stripe webhook. Gated cancelled users now redirect to `/app/reactivate`
(the mobile boot route's `gateRedirect` reflects this).

Mobile shipped now:
- `CoachClientResponse.subscriptionEndedAt` (optional) → "Subscription ended"
  badge on ClientCard (connection is paused, not removed; clears on
  reactivation).

Web-only by design (see web-parity-gaps.md): the `/app/settings/cancel`
pre-cancellation screen, `/app/reactivate` landing, and the dashboard
welcome-back banner — all payment flows under the store-policy constraint;
mobile's subscription screen is read-only and points to makeitcompound.com
(no in-app checkout/portal — 2026-06-24).

---

# Gap 3 — Method-aware mobile app (2026-06-11)

**Every "Mobile UI deferred" budget-method note above (Sprints 1–5, Gaps
2/8/9, existing-user migration) is now SHIPPED**, except the items
explicitly rationale-listed in [web-parity-gaps.md](web-parity-gaps.md)
(post-restore gap-review hint — no REST field; coach template builder /
override editor / methodology settings — desktop workflows; semantic-search
affordance). The surface was already REST-first, so this was UI-only on
mobile plus ONE new server route.

**Server (web repo):** NEW `GET /api/budget-method/restorable`
(`budgetMethodRestorableResponseSchema` — active setup's method + restorable
predecessor `{ archivedSetupId, archivedAt, summaryLine, templateWarning }`);
the recap builder was extracted to `lib/budget-methods/restore-summary.ts`
and is shared with the web restore-offer page. `packages/shared/types/
budget.ts` now re-exports all Sprint 3–5 wire types (50/30/20, custom,
settings/change/initialize/restore/restorable). **Needs a deploy to both
envs before the mobile restore-offer screen lights up** (everything else
rides routes deployed with Sprints 1–5).

**Mobile architecture:**
- `hooks/useBudgetMethod.ts` — THE one way components learn the method
  (GET /api/budget-method: resolved method, setupCompletedAt,
  allowClientChoice, coachName, isSharedBudget). Module-level AppState
  listener invalidates it on foreground (method can change on web while the
  app is open). Never hardcode a method string in component logic; routing
  maps live in `constants/budgetMethods.ts` (METHOD_FLOW_ROUTE,
  METHOD_LABEL, METHOD_UNAVAILABLE_COPY).
- `constants/colors.ts` gained theme-dynamic `methodColors` (three-bucket
  teal/amber/coral — Plan Ahead's own palette, never reuse; zero-based pace
  emerald/amber/rose; 50/30/20 needs/wants/savings accents) and
  `customRampColors` (the 8 design-system ramps the custom wire keys into —
  never render hex from the wire).
- **Onboarding** (expo-router routes, replacing the old hardcoded
  `build-budget.tsx`, now DELETED): `onboarding/method.tsx` (picker;
  coach-locked/already-chosen methods skip it via useBudgetMethod),
  `welcome-back.tsx` (migration interstitial → POST
  /api/budget-method/initialize), one multi-step flow per method —
  `plan-ahead.tsx` (detected fixed bills → day-to-day w/ 3-mo average →
  sinking funds w/ suggested presets → income + summary),
  `zero-based.tsx` (income → grouped category budgets w/ assigned-vs-income
  meter, complete blocked until balanced to zero), `fifty-thirty-twenty.tsx`
  (income → integer percentage steppers + presets, sum must be exactly 100 →
  bucket examples → review), `custom.tsx` (coach template intro → income →
  per-bucket targets w/ coach-derived prefill + allocation validation; 409
  no_coach_template → friendly exit to the picker), and `restore-offer.tsx`
  (restore vs start-fresh; custom 409 stale_buckets → warning + "Restore
  anyway" force re-POST). Flow exit = `hooks/useFinishMethodSetup.ts`: new
  users → the celebration screen (which still POSTs
  /api/onboarding/complete — ACCOUNT onboarding is separate from budget
  setup), everyone else → dashboard. `stores/onboarding.ts` steps are now
  welcome → connect-bank → method → complete. The preset lists in the
  plan-ahead/zero-based flows mirror `lib/budget-methods/defaults.ts`
  (server analytics allowlist) — keep in lockstep.
- **Dashboard** (`(app)/index.tsx`): `components/method-dashboard/
  MethodSection.tsx` routes on useBudgetMethod — zero-based / 50-30-20 /
  custom render their section (mirroring the web `components/dashboard/
  [method]/` components, incl. manual mapping: zero-based unmapped queue →
  category BottomSheet, 50/30/20 + custom recent-transaction rows → bucket
  reassign; all POST the method's /mappings route and invalidate the
  summary). plan_ahead renders NOTHING extra — web parity: the three-bucket
  method IS the standard envelope dashboard — and the Top-categories block
  is hidden for the other methods (their section replaces it). Incomplete
  setup → SetupInProgressCard (Continue setup); no method →
  once-per-launch redirect to welcome-back (module-level guard, mirrors
  web's setup_prompted_at gate) then a ChooseMethodCard; partner view
  (Gap 2) → "Viewing [owner]'s budget" banner, and setup cards are
  suppressed (partners can't run setup — owner_only).
- **Settings** → Money → "Budget method" (`settings/budget-method.tsx`):
  current-method card; partner message (isSharedBudget) > coach-managed
  message (!allowClientChoice) > change panel (picker cards minus current,
  archive warning, confirm → POST change → restore-offer when
  hasPriorSetupForNewMethod else the flow). No optimistic method switch —
  an offline failure leaves the current method untouched.
- **Coach:** `components/ui/ClientMethodSummary.tsx` on ClientCard — per-
  method rollup variants (plan-ahead three-bucket mini bar, zero-based
  over-budget counts + largest overrun, 50/30/20 actual/target pcts, custom
  template name + top-bucket dots) + "Awaiting setup" badge; "Method
  changed" badge on the card and a dismissible banner on the client
  dashboard (`POST .../acknowledge-method-change`, new
  `api.coach.acknowledgeMethodChange`).
- **Categorization decision:** the transaction-detail screen keeps the
  regular category picker (web parity — method mapping lives on the method
  dashboards, not the transactions surface; zero-based/50-30-20/custom
  mappings are separate tables from `transactions.category_id`).

Verified 2026-06-11: mobile `tsc --noEmit` 0 errors, `vitest run` 48/48,
`expo lint` 0 errors, `expo export --platform ios` green (typed routes
regenerated via a brief `expo start` per the known gotcha); root `tsc` 0
errors, jest (shared + budget-methods + budget-method API: 148/148), eslint
clean on changed web files.

---

# Gap 12 — Mobile completeness pass (2026-06-12)

The Gap-12 brief was written against the pre-rebuild architecture
(`screens/app/...`, `ApiClient`, invented `/api/app/*` endpoints); per the
running-code-precedence rule it was executed as an AUDIT against the real
app, building only what was genuinely missing. Most of its scope had already
shipped (household settings/partner view/permissions in Gaps 2+3,
cancellation badges in Gap 5, method error states in Gap 3, settings parity,
optimistic transactions/budget/notes mutations, iOS privacy manifest +
Face-ID copy in Session 3).

**Built this pass:**

- **Coach onboarding checklist (Gap 10 mobile UI)** —
  `components/CoachOnboardingChecklist.tsx` on the coach dashboard header
  (renders only when `should_show`; custom-template step gated by
  `custom_step_applicable`; dismiss = `POST /api/coach/onboarding/dismiss`).
  New `api.coach.getOnboardingProgress/dismissOnboarding`,
  `queryKeys.coach.onboarding`, `CoachOnboardingProgressResponse` re-exported
  through `@compound/shared`. Invite + first-note mutations invalidate the
  key (steps flip server-side). Methodology/template steps navigate to coach
  settings (the workflows themselves stay web-only).
- **Mobile lifecycle analytics** — five new CLIENT_EVENTS (`app_opened`,
  `app_foregrounded`, `push_notification_received`,
  `push_notification_tapped`, `dashboard_tab_switched`) added to
  `CompoundEvent` + the `/api/analytics/event` allowlist and fired from the
  root layout (mount, AppState listener, notification received/response
  handlers incl. cold-start taps) and `TabBar`. Call-site map updated in
  docs/product-analytics.md. `push_notification_received` fires on
  FOREGROUND receipt only — background receipts run no JS.
- **Push routing + channels** — server `notify()` now stamps `data.type` and
  an Android `channel_id` (`androidChannelForType` in
  lib/notifications/push.ts: `budget-alerts` / `coach-activity` / `account`);
  the client creates the matching channels (plus legacy `default`) in
  `registerForPushNotifications` AND mirrors the type→channel map in its own
  `androidChannelForType` (used by `presentForegroundPush`) — KEEP ALL THREE
  IN LOCKSTEP.
  `routeForPushData` gained bills/subscriptions/reports/goals/debts/
  notifications paths + spending_anomaly/recurring_detected/monthly_report/
  plaid_connected/subscription_trial_ending/coach_disconnected type
  fallbacks; new `pushNotificationType()` helper feeds the analytics events.
  vitest push suite extended.
- **Winback push complement (server)** — `src/workers/cron/winback.ts` sends
  a native push alongside the day-1 and day-7 emails (day 7 reuses the AI
  observation as the body; day 30 deliberately email-only). Dedup rides the
  existing notification_log stage guard; requires `FCM_SERVICE_ACCOUNT_JSON`
  on the CONSUMER worker (no-op without — CLAUDE.md env + mobile checklist
  note updated). Mobile reactivation screens remain web-only (IAP non-goal).
  (The quiet-hours suppression it originally shipped with was removed
  platform-wide 2026-07-07.)
- **Offline handling** — `lib/queryClient.ts` now wires React Query's
  `onlineManager` to NetInfo (it otherwise believes RN is permanently
  online), queries are `networkMode:"offlineFirst"` (serve cache, pause
  retries offline, resume on reconnect; TypeError retries ×3), mutations are
  `networkMode:"always"` — NOT "online", which would silently queue+replay
  offline writes and break the optimistic-rollback contract. `ErrorState`
  gained an `error` prop: connection failures (TypeError) or NetInfo-offline
  render "Can't reach Compound" copy. The dashboard keeps cached data on a
  failed refetch and shows a "Showing saved data — last updated HH:MM" wash
  instead of the full-screen error (full error only when there is no cache).
- **Cross-launch query persistence (2026-06-17)** — the React Query cache is
  now persisted to disk so a cold start (or an iOS memory eviction) hydrates
  instantly from the last session and refetches in the background, instead of
  re-showing skeletons. `lib/queryPersist.ts` builds a
  `PersistQueryClientProvider` persister over **encrypted MMKV**
  (`react-native-mmkv` v4, a Nitro module — `react-native-nitro-modules` is a
  direct dep; AES key generated once via `expo-crypto` and kept in
  expo-secure-store, never in MMKV). Wired in `app/_layout.tsx`: the splash is
  held until the persister resolves, the provider is gated on it, and the
  `buster` embeds `${userId}:${appVersion}` so a different account's blob is
  discarded rather than restored. `boot` is excluded from dehydration
  (session/gate is always fetched fresh); `signOut` calls
  `clearPersistedCache()` to wipe on explicit logout. `gcTime` was raised to
  24h to match the persisted `maxAge` (a shorter gcTime would GC restored
  queries on hydration). **Build impact: this adds a native module — a new
  dev-client / EAS build is required (does NOT work in Expo Go).** Also added
  `placeholderData: keepPreviousData` to the transactions infinite query so
  changing the search/category/date filters keeps the previous rows on screen
  instead of flashing a skeleton (the only in-screen param-swap list;
  analytics/net-worth use fixed keys and `reports/[month]` is route-based, so
  neither benefits).

**Needs a server deploy** (both envs) before the corresponding behavior
lights up: analytics allowlist additions, `data.type`/`channel_id` on
pushes, winback push. The Android channels + checklist are JS-side (Metro
reload), but channel routing only matters once the server sends channel_id.

Verified 2026-06-12: mobile `vitest run` 49/49, `expo export --platform
ios` green, eslint 0 errors on changed files; root jest (push wiring/
dispatch/transport 14/14, packages/shared 40/40), eslint clean. tsc (root
and mobile) reports errors ONLY in the in-flight pay-yourself-first method
work that was mid-development in the same working tree — zero errors in any
file this pass touched.

## Sprint 6 — Pay Yourself First (2026-06-12)

PYF shipped with full mobile parity in the same change (no deferral):

- **Onboarding** — `app/onboarding/pay-yourself-first.tsx` (income → savings
  target → summary; segmented fixed-$/percentage control, 10/15/20% chips,
  ±1% stepper 5–50%, live "available to spend" readout — server recomputes
  the derived cents on every save; the screen only previews, $1 floor
  mirrored). Resume via GET savings-target. Routed by `METHOD_FLOW_ROUTE`
  (picker cards + order are API-driven — PYF arrives first from the server).
- **Dashboard** — `components/method-dashboard/PayYourselfFirstSection.tsx`
  in the Gap-3 method router: available-to-spend hero + green/amber/danger
  progress, savings-transfer status (best-effort copy: 'untrackable' =
  "status unknown", never "not recorded"), 60-day upgrade prompt (dismiss is
  forever, server KV), plain feed with NO category metadata. The
  flag-for-coach action is a row tap + ActionSheet (the codebase's row-action
  idiom, used instead of the spec'd swipe gesture — FlashList swipe infra
  doesn't exist and wasn't worth adding for one boolean).
- **Coach** — `ClientMethodSummary` PYF variant (savings chip ✓, spent-of-
  available mini-bar, ⚑ flagged count). Coach flag review stays web-only for
  now (read-only coach zone unaffected — review is a coach-workflow write on
  a coach-facing resource, server route exists for a future screen).
- **API** — `api.budgetMethod.payYourselfFirst.*` (saveIncome,
  setupState, saveSavingsTarget, complete, summary, flagTransaction,
  dismissUpgradePrompt) + `queryKeys.budgetMethod.payYourselfFirst*`.
  Stable codes: income_missing | target_invalid | target_exceeds_income |
  target_missing. Wire types re-exported via `packages/shared/types/budget.ts`.

# Gap 13 (2026-06-12) — Budget targets editor (full parity, same change)

- **Screens** — `(app)/settings/budget-targets/`: `index` (method-aware row
  list; PYF replaces to Budget method; custom + partner views are read-only
  notices), shared `income` (method-specific hint; ZB gets "review your
  categories"), `three-buckets-daytoday` (3-month-average reference),
  `three-buckets-bills` + `three-buckets-funds` (swipe-to-delete, inline edit,
  clean-replace saves through the onboarding endpoints; fund removal with
  saved progress confirms via ActionSheet), `fifty-thirty-twenty-percentages`
  (± steppers, sum-to-100 gate), `fifty-thirty-twenty-categories` (bucket
  pill → ActionSheet picker, swipe-to-remove, "applies to new transactions"
  note), `zero-based-categories` (tap-to-edit inline auto-save, swipe-to-
  delete with the reassign/orphan ActionSheet flow, income-vs-assigned
  footer — unbalanced budgets allowed, advisory only).
- **API** — `api.budgetMethod.targets.*` (state, updateIncome,
  savePlanAheadDaytoday, saveFiftyThirtyTwentyPercentages/Categories,
  add/update/deleteZeroBasedCategory) + `queryKeys.budgetMethod.targets`.
  `ApiError` now carries the full parsed error `body` so screens can read
  `extra` fields (the 409 `transactions_mapped` count). Stable codes:
  income_invalid | setup_missing | method_mismatch | percentages_invalid |
  transactions_mapped | same_category | owner_only.
- **Deviation from the Gap-13 brief**: web uses ▲/▼ buttons instead of drag
  handles for ZB reorder (PATCH sortOrder is the contract; drag infra wasn't
  worth adding); mobile omits manual reorder for now (same endpoint ready).
- **Entry point moved (2026-06-12)**: targets are edited FROM the Budget tab
  — an "Edit budget targets" row on `(app)/budget.tsx` (rendered with a
  completed setup + resolved method) opens the budget-targets index; the
  Settings → Money row was removed. Mirrors web, where the editors render
  inline on `/app/budget` (`components/budget/targets/BudgetTargetsSection`)
  and `/app/settings/budget` is now a redirect. The screens' file paths are
  unchanged (`(app)/settings/budget-targets/` — the URL segment is
  invisible to users). PYF on web also gained an inline savings-target
  editor; mobile keeps routing PYF to the Budget method screen (already
  editable there).

# Web onboarding seam fix (2026-06-12) — no mobile change required

Web converged on the flow shape mobile already had: the account wizard's
standalone "Done 🎉" step was removed; the Accounts step now calls
`completeOnboarding()` directly and its method-aware redirect carries the
user into the method picker / method flow, with the celebration moved to the
END of method setup (mirrors mobile's `/onboarding/complete` screen). Web
added a shared 5-phase `OnboardingProgress` strip across wizard + picker +
method flows, shown only for a FIRST setup (`dbIsFirstBudgetSetup` — no
archived budget_setup rows), so method-change/restore re-entries don't get
new-user chrome. `ONBOARDING_TOTAL_STEPS` is now 3 (mobile never posts
onboarding steps, so no client impact). Mobile is already the reference
implementation here — nothing to mirror.

# Method-aware page surfaces (2026-06-12) — mobile shipped in the same change

Every consumer page now frames around the resolved budget method (spec:
`specs/budget-methods.md` §Method-aware page surfaces). Mobile parity shipped
WITH the web change — no deferrals except as noted:

- **Budget screen** — PYF + complete setup REPLACES the envelope UI
  (`PayYourselfFirstSection` inside a ScrollView with pull-to-refresh);
  zero-based/50-30-20/custom render their dashboard section above the
  envelope list (current month only, `marginHorizontal:-16` wrapper cancels
  the list padding); plan-ahead renders `PlanAheadBucketBand` (new, in
  `components/method-dashboard/`, colors from `methodColors` bucket palette)
  fed by new optional `planAhead` + `monthlyIncomeCents` on
  `BudgetMethodSettingsResponse` via `useBudgetMethod` (hook extended; also
  `payYourselfFirst.savingsTargetCents`).
- **Transactions** — `TransactionRow` shows a success-variant Badge for the
  new optional `transaction.methodBucket` (server resolves mapping-table
  methods only; absent for plan-ahead/PYF/older servers).
- **Ask** — answer bubbles render "Based on your X budget" from the new
  optional `methodName` on `AskResponse`.
- **Reports** — `[month].tsx` renders the `methodName · methodSummary` card
  (optional fields; legacy reports skip it).
- **Analytics** — new `MethodLensCard` (self-fetching
  `GET /api/analytics/method-lens`, `api.budgetMethod.methodLens`,
  `queryKeys.budgetMethod.methodLens`); renders nothing on null lens
  (zero-based/custom by design) / error / older server.
- **Forecast** — liquid-cash card appends the `methodCommitments` line
  (optional field on the forecast payload).
- **Bills** — "Not in your plan" card from the new optional
  `planAheadCoverage` on `BillsResponse` (plan-ahead only).
- **Goals** — PYF "built-in first goal" header card from
  `bm.payYourselfFirst`. The web's plan-ahead sinking-funds cross-link is
  deliberately NOT mirrored: mobile models sinking funds as a goal TYPE, so
  the pointer would be wrong here.
- **Settings** — categories + rules screens show the PYF explainer
  (categories/rules feed analytics only, never the budget). Web's cancel
  screen method-name copy has no mobile counterpart (billing is
  portal-only on mobile — existing deferral).

All new wire fields are `.optional()` — an app build older than the server
(or vice versa) degrades to the generic surface.

## Sprint 7 — Envelope method (2026-06-12)

Mobile mirror of the new envelope budget method (server detail:
specs/budget-methods.md §Envelope). Strict carry semantics: unspent AND
overspent balances roll into next month; `carryInCents` on the summary wire
MAY BE NEGATIVE.

- **API** — `api.budgetMethod.envelope.*` (saveIncome / setupState /
  saveEnvelopes / complete / summary / mapTransaction); the summary GET is
  also the server's lazy month-roll trigger. Query keys
  `budgetMethod.envelopeSummary` / `envelopeSetupState`. Wire types
  `EnvelopeSummaryResponse` / `EnvelopeSetupStateResponse` re-exported via
  `@compound/shared`.
- **Onboarding** — `/onboarding/envelope` (income → fund envelopes with the
  preset list mirroring `ENVELOPE_DEFAULT_ENVELOPES` server-side — keep in
  lockstep — ADVISORY unfunded readout, envelopes need NOT sum to income →
  review + complete). Registered in `METHOD_FLOW_ROUTE` + `METHOD_LABEL`
  ("Envelopes").
- **Dashboard** — `EnvelopeSection` in `components/method-dashboard/`
  (rollup line, per-envelope spend-down bars vs funded + carry with the
  carry chip — `colors.success` surplus / `colors.danger` deficit — and the
  "Needs an envelope" queue with a BottomSheet picker →
  `POST /api/envelope/mappings`). Wired into `MethodSection` (home) and the
  budget screen's method-framing block.

# Method-aware system surfaces (2026-06-12, round 2) — mobile pieces

Server-driven, so mobile work was small (all optional wire fields):

- **Home screen** — `GET /api/mobile/dashboard` may set
  `safeToSpendSource: "pay_yourself_first"`; the card relabels to
  "Available to spend", the summary arc grades spend vs available
  ("% of available"), and the footer line becomes "available after savings".
  Older servers omit the field → unchanged UI.
- **WeeklyPulse** — `GET /api/insights/latest` may carry `methodName`;
  the insight card shows "Framed for your X budget".
- PYF threshold-alert pushes, the `pyf_transfer` win, the method-aware
  health score, and the report-email method line are entirely server-side —
  nothing to mirror.

# Method-surface audit fixes (2026-06-12, round 3) — mobile pieces

Closing the envelope/plan-ahead gaps the method-surface audit found (server
detail: specs/budget-methods.md §Envelope Coach surfaces + Post-setup edits):

- **Envelope targets editor** — `settings/budget-targets/envelopes.tsx`
  (tap-to-edit name/funding, swipe-to-archive, add; mirrors the zero-based
  screen's idiom). Funding changes apply from NEXT month (server freezes the
  current month's ledger snapshot); archive is always a soft delete. API:
  `api.budgetMethod.targets.{addEnvelope,updateEnvelope,archiveEnvelope}`;
  state comes back on `BudgetTargetsStateResponse.envelope` (`.optional()` —
  older builds unaffected). Index row added for envelope users.
- **Coach roster envelope variant** — `ClientMethodSummary` renders
  `budgetSummary.envelope` (count · spent-of-available · over/carried
  chips + MiniBar). Older servers omit the sub-object → neutral label
  fallback (already in place).
- **Plan-ahead home band** — `MethodSection`'s plan_ahead case now renders
  `PlanAheadBucketBand` (was `null`), web-dashboard parity; the
  Top-categories block stays alongside it (the classic view IS the
  method's day-to-day surface). Data was already on
  `BudgetMethodSettingsResponse.planAhead`.
- **Transactions** — per-row `methodBucket` chips now also arrive for
  envelope users (server-side change to GET /api/transactions; no client
  work).

---

## 2026-06-12 parity-audit pass (web feature-audit follow-up)

A full-feature audit found four web surfaces with no REST mirror / mobile
counterpart and no parity-gaps row. All four were closed in one pass:

1. **Category savings targets** (sinking funds, migration 0059) —
   `GET/PUT/DELETE /api/budget/targets` (shared writes in
   `lib/mutations/category-targets.ts`; GET returns server-computed progress,
   savedCents = current-month rollover carry). Mobile: "Savings target"
   section in the budget screen's category sheet (`(app)/budget.tsx`
   CategorySheet) — progress bar, suggested monthly, editor with optional
   DateField deadline, remove. Query key `queryKeys.budget.targets`.
2. **Interest Paid** — web page aggregation extracted to
   `lib/interest/summary.ts`, exposed as `GET /api/interest`
   (`interestSummaryResponseSchema`). Mobile screen `(app)/interest.tsx`
   (hidden tab + Settings → Money row): stat cards, biggest-source card with
   payoff what-if (chips + shared `amortize` from `utils/payoff.ts`, jest
   sync-guarded against web's `lib/interest/payoff.ts` like brand.ts),
   by-account list with Set APR sheet (upserts a debts row — web
   ManualAprForm parity), avalanche payoff order, 1098 entry sheet
   (PUT /api/tax-inputs accepts dollar strings on the *Cents fields),
   stacked 13-month chart (`interestKindColors` in constants/colors.ts),
   recent charges.
3. **Stale-subscription snooze** — op `snooze_stale` added to
   `POST /api/recurring/overrides` (requires `frequencyMonths`); the
   RecurringOverrideSheet shows "Still active — hide the alert" when the
   merchant is stale (subscriptions screen passes `stale`).
4. **One-tap rule learning** — `createRule: true` on
   `PATCH /api/transactions/[id]` (shared
   `lib/mutations/category-rule-learn.ts`, extracted from the web action);
   transaction detail screen gained "Always use this category for X".
   `transactionPatchSchema` in `packages/shared/schemas/transaction.ts`
   carries the new field.

Specs updated: mobile-and-api.md (mirror map rows), budgets-goals-debts.md,
transactions-and-categorization.md; web-parity-gaps.md inventory notes the
additions.

## 2026-06-12 — Archived-category resolution + inline method-bucket assignment

- **Archived categories resolve (resolve-vs-offer rule).** `api.categories.list`
  now fetches `?includeArchived=1` — archived categories must keep labelling
  their historical transactions (an active-only lookup map rendered them
  "Uncategorized", the 2026-06-12 prod incident). Every screen builds its
  `catById` from the FULL list; pickers (`CategoryPickerSheet`, filter chips,
  budget rows) filter `!c.archivedAt` before OFFERING. `listAll` is now a
  deprecated alias of `list`. Web mirror: categories KV cache v4 +
  `pickerCategories()` (specs/transactions-and-categorization.md).
- **Budget-assignment card on the transaction detail screen**
  (`components/MethodBucketCard.tsx`): for the four mapping-table methods,
  shows the row's method bucket (new optional `methodBucket` /
  `methodBucketId` wire fields on the txn list AND single-txn GET) and lets
  the user assign/correct via the existing `api.budgetMethod.*.mapTransaction`
  routes (manual wins over AI; partner may assign — Gap 2). Options come from
  the method summary (`summary(true)` — cheap `?map=0` read, shares the
  dashboard section's query key). Renders nothing for plan-ahead/PYF/
  incomplete setup. Web mirror: `MethodBucketChip` inline picker on the
  transactions list (specs/budget-methods.md §Inline bucket assignment).

## 2026-06-12 — Web budget-target editing moved inline (mobile mirror deferred)

Web folded the budget-targets editors INTO the method dashboards on
/app/budget (per-line edit/delete + add at the top of each list via a
`canEdit` prop on EnvelopeDashboard / ZeroBasedDashboard /
FiftyThirtyTwentyDashboard / PlanAheadBucketBand /
PayYourselfFirstDashboard; the standalone `*TargetsEditor` components were
deleted, BudgetTargetsSection is now just the income card + partner/custom
notices). **Endpoints, error codes, and the mobile screens are unchanged** —
mobile keeps its `(app)/settings/budget-targets/*` editor screens reached
from the Budget tab. Mirroring the inline-row editing pattern into the
mobile dashboard sections is DEFERRED: dedicated editor screens are the
native-platform idiom for multi-field forms, and the data contract didn't
change. Two `.optional()` summary fields were added for the web inline
editors and are available to mobile if/when it mirrors:
`envelopes[].monthlyFundingCents` on GET /api/envelope/summary and
`categories[].sortOrder` on GET /api/zero-based/summary
(specs/budget-methods.md §Budget targets editor).

## 2026-06-12 — Plan-ahead coverage chips on the subscriptions surface

Mirrors the bills-page coverage band onto the subscriptions list, per row:
plan-ahead users with a completed setup see "In your plan" / "Not in plan"
chips on each non-stale subscription (web `/app/subscriptions` + mobile
subscriptions screen). Wire: new optional `planAheadCovered` boolean on
`recurringMerchantSchema` (GET /api/insights/recurring) — absent for every
other method and on stale rows; same `computePlanAheadBillsCoverage` helper
as GET /api/bills. Mobile renders Badge variant success/warning in
`mobile/app/(app)/subscriptions.tsx` (spec: budget-methods.md §Method-aware
page surfaces → Subscriptions).

## 2026-06-12 — Pickers/lists alphabetized + per-kind "Recent" groups (web)

All web pickers now list A-Z with a "Recent" MRU group on top, per picker
kind (`lib/ui/category-sort.ts` `useRecentPicks`/`recordRecentPick`,
rendered by `components/app/PickerOptions.tsx`): categories (existing),
envelopes, zero-based categories, custom buckets. Lists are alphabetical
too: `dbListEnvelopes` now orders `name COLLATE NOCASE` (so the mobile
EnvelopeSection rows + its assign sheet are A-Z server-side with no app
change), the categories REST GET orders `name COLLATE NOCASE` (mobile
CategoryPickerSheet + settings list already consume it), and the classic
budget page sorts rows A-Z within each group. Zero-based categories keep
their user-controlled sortOrder (explicit reorder UI); custom buckets keep
coach template order on card grids.

DEFERRED (mobile): a "Recent" MRU group in the mobile pickers
(CategoryPickerSheet, EnvelopeSection assign sheet). The sheets are
searchable and now alphabetical, so recents are a smaller win than on web
dropdowns; needs a small persisted MRU store (NOT secure-store-sensitive)
if mirrored later.

## 2026-06-12 — Budget income syncs from profile take-home (all methods)

Effective monthly income is now resolved at READ time (web
`lib/budget-methods/income.ts`): the declared profile take-home
(`profiles.monthly_income_cents`, household-SUMMED across members) wins
over `budget_setup.monthly_income_cents`. Mobile impact, all mirrored:

- `BudgetTargetsStateResponse` gained optional `incomeSource`
  ('profile'|'setup'|null); when 'profile' the budget-targets Income screen
  renders the synced value read-only with an "Update in Profile" button
  (PATCH would 409 `income_synced`, message added to
  `lib/errors/messages.ts`).
- The Profile screen now edits `monthlyIncomeCents` (CurrencyInput; PATCH
  /api/profile already supported it) and invalidates budget-method +
  dashboard queries on save so synced income refreshes immediately.
- Onboarding setup-state responses gained optional
  `incomeSyncedFromProfile`; all six method income steps prefill from it
  and render the CurrencyInput non-editable with a "synced from your
  profile" note when true.
- Dashboard/summary numbers (PYF available-to-spend, envelope unfunded,
  50/30/20 dollar targets, coach roster) flow from the server overlay — no
  further app change needed.

## 2026-06-12 — Merchant mapping rules for the four mapping methods (server-side only)

Manual transaction→bucket assignments (envelope / zero-based / 50-30-20 /
custom) now implicitly learn a merchant rule (`method_mapping_rules`,
migration 0097): the rule back-applies to the rest of the current month on
save, and every summary read replays rules BEFORE the AI pass as
`source='rule'` (spec: specs/budget-methods.md §Mapping rules).

Mobile impact: NONE — the app calls the same `/api/<method>/mappings` POST
and `/api/<method>/summary` GET, so it inherits learning and rule replay
with no app change. Mapping `source` values the app may see now include
`'rule'` (alongside `'manual'`/`'ai'`); anywhere that flags "AI-categorized"
off `source === 'ai'` keeps working unchanged (rule rows are deterministic
replays of the user's own assignment — no badge needed).

## 2026-06-12 — Category links (single-dropdown unification, migration 0098)

A ledger-category→bucket link ("Always put Dining in Eating out") makes a
category pick also assign the method bucket — the category picker becomes
the one dropdown; the bucket card stays as display + per-row override
(spec: specs/budget-methods.md §Category links).

Mobile changes shipped in this slice:
- `api.budgetMethod.methodLinks` (list/create/remove → /api/method-links)
  + `queryKeys.budgetMethod.methodLinks`; wire shapes
  `MethodLinksResponse` / `MethodLinkSaveResponse` re-exported via
  `@compound/shared`.
- `MethodBucketCard` offers an "Always put <category> in <bucket>?" alert
  after a manual assign (skipped when the link already matches) and now
  sorts dynamic bucket lists A-Z (50/30/20 keeps needs/wants/savings).
  The transaction detail screen passes the row's category and invalidates
  budget-method + detail queries after a category PATCH so a link-driven
  auto-assign shows up immediately.
- Server-side auto-assign on category change comes free through the
  existing PATCH /api/transactions/[id] mirror.

Follow-up (same day): link-management UI shipped on both platforms —
web `CategoryLinksCard` on /app/budget, mobile Settings → Budget targets →
Category links (`category-links.tsx`, entry row in the budget-targets
index; custom clients get the row too — links are their own categorization
config, not coach structure).

---

## 2026-06-12 — Pending mobile work (deferred with rationale)

The 2026-06-12 web changes shipped with their REST mirrors + mobile API
methods. The two screens that were deferred are now **SHIPPED (2026-07-01)**:

1. **Homework (coach_assignments) — SHIPPED 2026-07-01.**
   Client-side `HomeworkCard` built at
   `mobile/components/HomeworkCard.tsx` — expandable assignments with
   done/open toggle (checkbox), body text, and a response note textarea.
   Mounted on the consumer dashboard (`(app)/index.tsx`) below
   `CoachTasksCard`. Uses `api.assignments.*` + `queryKeys.myAssignments`.
   Coach compose/list side remains web-only by design (practice-management
   workflow, desktop-first).
2. **Live session mode — client side SHIPPED 2026-07-01.**
   `useSessionFollow` hook (`mobile/hooks/useSessionFollow.ts`) listens for
   `SESSION_NAV_EVENT` emitted by the extended `useRealtime` hook (which now
   handles `session_nav` DO messages via `DeviceEventEmitter`). First push
   shows a toast with a "Follow" action (20s auto-dismiss); subsequent pushes
   navigate immediately. Path validation maps the web `/app/*` allowlist to
   mobile expo-router hrefs — only safe product screens, never
   settings/billing/security. Mounted in `(app)/_layout.tsx` with the same
   `session + gate=allow + !isCoach` guard as the realtime socket. `Toast`
   extended to support an optional `action` prop (longer auto-dismiss for
   action toasts).

Already mirrored (no work needed): sponsored seats (coach toggle + client
"covered by your coach" notice), password sign-in (login screen + Security
screen set/change), weekly digest (settings toggle; delivery is push/bell),
contextual coach nudge (server-side notification — bell renders it).

## Merchant auto-map overrides (2026-06-18) — management shipped, inline action deferred

The "never auto-categorize this merchant" feature (migration 0105) shipped on
BOTH platforms as a management list under Settings → Auto-Categorization (web
`/app/settings/rules`, mobile `(app)/settings/rules`) — add a merchant, toggle
defaults (Amazon/eBay/Etsy/Walmart/Target) on/off. API: GET/POST
`/api/settings/merchant-automap`; web also has `setMerchantAutomapAction`.
Backend enforcement (partitionAbstained in all four `mapUnmapped*` +
rule-learning guard) is live.

Inline action SHIPPED (both platforms): "Never auto-categorize <merchant>" is
an option in the per-transaction method-bucket control — web
`app/(app)/app/transactions/MethodBucketChip.tsx` (extra `<option>` in the
assign dropdown, fed `merchant` from `TransactionRow`) and mobile
`components/MethodBucketCard.tsx` (action in the assign sheet, fed `merchant`
from `transactions/[id].tsx`). The natural discovery point when a merchant
lands in the wrong bucket. Nothing outstanding on this feature.

# Adaptive large-screen support, Android (2026-07-06)

Response to the Play Console Android-16 large-screen warning (orientation/
resizability restrictions ignored on ≥600dp screens when targeting SDK 36).
Scope: Android only, adaptive foundation (single-column layouts capped +
centered, rotation on large screens) — NOT a tablet redesign; phones stay
portrait; iOS untouched (`supportsTablet: false`, app.json portrait lock).
Conventions: mobile/CLAUDE.md §Adaptive layout; spec: specs/mobile-and-api.md
§Adaptive layout & orientation; deliberate non-goal row (multi-column/two-pane
+ iPad) added to web-parity-gaps.md.

What shipped:
- `constants/layout.ts` (600dp threshold, 672 content cap, 640 sheet cap) +
  `hooks/useBreakpoint.ts` (window-based).
- `Screen` caps + centers content (plain + scrollable modes, `fullWidth`
  escape hatch) and now applies `insets.left/right` for landscape cutouts;
  welcome screen + `AppLock` (outside `Screen`) cap their own columns.
- `BottomSheet` floats centered at ≤640 on wide screens (all corners rounded,
  `12 + insets.bottom` gap; `bottomSheetSnaps` grew a `hiddenExtra` param so
  the dismissed sheet fully hides); `ActionSheet` + `TabBar` tab row capped.
- Orientation: `expo-screen-orientation` (~9.0.9) + runtime policy in
  `lib/orientation.ts` (`useAdaptiveOrientation` mounted in root `_layout`,
  physical-screen-based, re-applies on fold/unfold) + config plugin
  `plugins/withAndroidAdaptiveOrientation.js` rewriting MainActivity to
  `screenOrientation="unspecified"` (registered in app.json).

**Release gotchas:**
- **Fresh NATIVE build required** (new native module + manifest change — an
  EAS Update/JS reload is NOT enough). Bump `android.versionCode` when
  shipping.
- Verified: vitest (orientation policy, plugin manifest transform on a fake
  manifest, extended sheet geometry, toast-over-modal still green), tsc,
  `expo export`, and `expo config --type introspect` shows MainActivity
  `screenOrientation: unspecified`. A real `expo prebuild` run was NOT done
  (it would wipe the local `android/` signing config — see
  local-android-build.md); the next prebuild/EAS build picks the plugin up.
- **Emulator matrix still to run before release:** Pixel 9 API 36 (stays
  portrait), Pixel Tablet API 36 (rotation, centered column, floating sheets,
  split-screen), resizable-emulator foldable (fold/unfold re-lock), both
  themes on tablet.
- The Play warning won't fully clear: Plaid's `LinkActivity` keeps its own
  in-SDK portrait lock (Android 16 ignores it on large screens; harmless).

# Compound Wrapped (2026-07-07, growth WS-14) — mobile screen SHIPPED 2026-07-09

`mobile/app/(app)/wrapped.tsx` renders the `GET /api/wrapped?year=` stats
natively (default year = the server's `currentWrappedYear` — previous year
through January, like web) with `WrappedSkeleton` /
EmptyState-below-3-months / ErrorState. Entry points: a header card on the
reports list + the December push (actionUrl `/app/wrapped` now routes to
`/(app)/wrapped` in lib/push.ts).

**Public share link (same change):** `api.wrapped.getShare/createShare/
revokeShare` ride `GET/POST/DELETE /api/wrapped/share`; create hands the URL
straight to the native share sheet (`Share.share({ message: url })`), with
an unshare button when active. The public page shows a WHITELISTED snapshot
frozen at share time (counts/percentages/directions/method label — never
dollar amounts, accounts, merchants, category names, or the user's name);
the shows/never-shows copy on the screen is part of the consent — keep it in
lockstep with `wrappedShareSnapshotSchema` (lib/mutations/wrapped-share.ts).
Stable error code `wrapped_not_ready` (409) when the year has < 3 active
months. The card-PNG share (`GET /api/wrapped/card`) is still web-only —
mobile shares the LINK instead (richer for the recipient; no binary
plumbing).

# Referral program (2026-07-07, growth WS-9) — mobile screen is a follow-up

The server side is complete: `GET /api/referrals` returns
`{ code, url, pendingCount, rewardedCount, rewardedThisYear, cap }` (web
surface: /app/settings/refer). A mobile "Refer a Friend" screen should ride
that mirror with the NATIVE SHARE SHEET (`Share.share({ message: url })`) —
the share sheet is the whole point of doing it on mobile. Entry point:
settings list. Reward notifications arrive as `system` pushes with
`metadata.subtype = "referral_reward"`; no client changes required for those.

# Card-free local trial restored (2026-07-07)

The consumer trial is 14 days, CARD-FREE, and tracked locally again (the
2026-06-24 card-required Paddle trial is gone; Paddle Prices carry no trial —
checkout charges immediately). Spec: specs/subscriptions-and-billing.md
§Invariants (trial bullet).

Mobile impact (parity handled in the same change — no client API drift):
- `/api/mobile/boot` already shares `ensureUserBootstrap`, which now creates
  the trialing row (plan `free_trial`, no billing refs) BEFORE the gate is
  computed — a brand-new mobile login passes straight to onboarding instead
  of the Paywall. No boot response-shape change; `gate`/`gateReason` codes
  unchanged.
- Paywall (`(app)/_layout.tsx`): `no_subscription` copy rewritten (trial now
  starts automatically; branch kept for the bootstrap-failure case) and a new
  `trial_expired` branch added ("trial ended — choose a plan on the web").
  Still store-safe text-only: no checkout link, domain as plain text.
- Settings → Subscription already renders `free_trial`/"Trial ends {date}"
  correctly — no change needed.
- Copy-only JS changes → an EAS Update is enough (no native rebuild).

# Milestone celebrations (2026-07-07, growth WS-4)

Four new notification types (`goal_completed`, `goal_halfway`,
`debt_paid_off`, `net_worth_milestone`) — server seams + weekly net-worth
cron; spec: specs/notifications-and-realtime.md §Milestone celebrations.

Mobile changes (all JS — an EAS Update suffices; the `milestones` Android
channel is created in registerForPushNotifications at next app start):
- `mobile/lib/push.ts`: `milestones` channel added to BOTH the per-type map
  and channel creation (lockstep with the server's androidChannelForType);
  tap-routing sends goal types → goals, debt_paid_off → debts,
  net_worth_milestone → net-worth.
- Notification settings screen: new "Milestones & Celebrations" toggle
  (`milestonesEnabled`, optional in the shared schema → older builds degrade
  gracefully, `?? true`).

# Health-score explanation + month-pace basis (2026-07-13)

The weekly health score's money factors now grade the MONTH'S PACE
(month-to-date, or the previous full month on early-month Mondays — fixes the
bill-cluster whiplash; spec: specs/budgets-goals-debts.md §Budget health
score), and every new `budget_health_scores` row persists a `ScoreExplanation`
(window bounds + basis, spent-vs-budget cents, savings-rate %, top-3
categories AND top-5 purchases with real names). `GET /api/health-score/latest`
returns it as an optional `explanation` field; the web dashboard modal renders
per-factor dollar lines, "Biggest spending areas", and "Largest purchases"
from it. Narratives are informational-only (no advice/hype; NARRATIVE_REJECT
guard).

Mobile impact — DEFERRED (view-only gap, no drift risk):
- Mobile surfaces the score via `/api/progress` (HealthScoreCard preview +
  the Progress screen), which carries score history only — mobile has no
  breakdown/components UI today, so there is no existing mobile surface now
  showing LESS than web; the gap is the new explanation modal itself.
- Follow-up when picked up: fetch `/api/health-score/latest` (bearer works,
  field is additive/optional) from the Progress screen and render the same
  per-factor lines + top-categories list; mirror the `Explanation` type from
  `lib/health-score.ts` `ScoreExplanation` (all new reads `.optional()` per
  the aggregate-fields rule).

# Dashboard month-pace + safe-to-spend breakdown (2026-07-13)

Web dashboard hero now (a) frames the spending cell as MONTH PACE (spend vs
plan prorated to today, method-aware via methodBudget — meter + "$X over/under
pace" + "$/day stays on plan"; pure math in lib/budget/month-pace.ts) and
(b) replaced the hover-only safe-to-spend "?" tooltip with a tap-to-open
dollar breakdown (income − spent − upcoming bills − earmarks; PYF variant).
Spec: specs/budgets-goals-debts.md §Dashboard hero explains its numbers.

Mobile impact:
- `GET /api/mobile/dashboard` now returns OPTIONAL `safeToSpendBreakdown`
  (shared schema `mobileDashboardResponseSchema`) — additive, older builds
  unaffected.
- DEFERRED mobile UI follow-up: render the breakdown behind the SafeToSpend
  card (data already in the payload), and add the month-pace meter to the
  mobile dashboard. NOTE: mobile month-pace needs the METHOD-AWARE plan;
  the web resolves it from the income-overlaid budget_setup row
  (methodBudget), which computeSafeToSpend does not expose — either extend
  computeSafeToSpend with an overlaid plan or add a monthPace block to the
  dashboard route when building this. Don't derive the plan from raw
  monthly_income_cents (income-overlay rule, specs/budget-methods.md).

# Pace/comparison framing on budget + analytics (2026-07-13, display-only)

Web additions (spec: specs/budgets-goals-debts.md §Dashboard hero explains
its numbers → "Extended to the other money headers"): the budget page's
overall bar now carries a today tick + "over/under pace · $/day stays on
plan" caption (live month only), and the analytics header shows "{Month} so
far: $X · ▲N% vs $Y by day D of {prev month}" (same-day-clamped comparison).
Display-only, no REST contract change. Mobile follow-up candidates when the
dashboard month-pace work (above) is picked up: budget screen overall bar +
insights screen header line — same pure helpers (month-pace math is in
lib/budget/month-pace.ts; mirror to packages/shared if mobile needs it).

# Android R8/minify enabled (2026-07-14)

Play Console flagged the app as unoptimized (obfuscation score 5%, R8 off).
Root cause: the RN template's `android.enableMinifyInReleaseBuilds` gradle
property defaults to false and nothing set it. Fixed in app.json via the
existing `expo-build-properties` plugin entry:
`android.enableProguardInReleaseBuilds: true` +
`android.enableShrinkResourcesInReleaseBuilds: true` (release builds only;
`android/` is gitignored/prebuild-regenerated, so gradle.properties edits
would not stick — app.json is the durable site).

- **Before promoting the first R8 build** (first Android build ≥ versionCode
  62 with this change): smoke-test login (Turnstile WebView), Plaid Link,
  Firebase push, Sentry event capture, biometric unlock — R8 can strip
  reflection-based code if a library's bundled consumer ProGuard rules are
  incomplete. If something breaks, add a `-keep` rule via
  `extraProguardRules` in the same expo-build-properties block; don't back
  out minification.
- The separate Play warning about deprecated edge-to-edge/window APIs
  (setStatusBarColor etc.) is 100% third-party (RN core StatusBarModule,
  react-native-screens, Material Components, Plaid SDK, expo-image-picker,
  expo-navigation-bar) — no app code to migrate; fixes ride the Expo SDK
  55/56 upgrade (fixed lib versions need RN ≥ 0.84). Low-severity advisory,
  not a blocker. Same for "upgrade to AGP 9.0": AGP (currently 8.11) is
  pinned by the Expo/RN gradle plugin and not independently upgradable.

## 2026-07-14 — smart transaction search (server-side + mobile parity landed)

`POST /api/app/transactions/search` (+ the coach mirror) runs the smart
pipeline (intent parse → exact SQL leg + semantic leg → rerank;
specs/ai-features.md §Smart transaction search). The response additions are
**additive/optional** (`intent` object + per-hit `source`), so an older
build still parses fine.

**Mobile UI landed same day** (`mobile/app/(app)/transactions/index.tsx` +
new `mobile/components/transactions/` files): a "Smart search" trigger row
renders under the plain filtered results (in the FlashList footer, and in a
scrollable variant of the "no matches" empty state) whenever the query is
≥3 words or contains a $amount/date word (`isSmartSearchEligible`,
`components/transactions/smart-search.ts`). Tapping it POSTs to the search
endpoint and renders a dedicated section reusing the existing
`TransactionRow` for hits, with intent pills (date range / amount bounds /
money in-out, `formatIntentPills`) above the results, example-query chips
(focused+empty search box, and again in the smart-results empty state), and
a thumbs up/down feedback row that fires `POST /api/feedback`
(`surface: "txn_search"`, optimistic "Thanks!", fire-and-forget). Loading
state is a named skeleton (`SmartSearchSkeleton`, ~5 rows) — never a
spinner; errors render via `InlineAlert` + `messageForError`.

`TransactionSearchResponse`/`TransactionSearchResult`/`TransactionSearchIntent`
are declared locally in `mobile/lib/api.ts` (not yet re-exported through
`@compound/shared`'s `types/api.ts` — that file wasn't in scope for this
change) alongside the new `api.transactions.search` and `api.feedback.submit`
methods. **Still deferred:** an "exact match" vs "related" section split
from `hit.source` (web hasn't built this either — pick it up together next
time the search UI is touched), and a dedicated `trackEvent` entry for smart
search (would require widening `lib/analytics.ts`'s `MobileEvent` allowlist,
out of scope here).

## 2026-07-14 — "Help me choose" method-picker quiz (web-only)

method quiz: web-first, mobile mirror pending. The consumer budget-method
picker (`/app/onboarding/method`, web) now has a collapsible 3-question
deterministic quiz (`lib/budget-methods/quiz.ts` +
`components/budget-methods/MethodQuiz.tsx`, no server call, no AI) that
recommends one of the user-selectable methods. Mobile's method-picker screen
has no equivalent yet — deferred, not a hard non-goal; port
`recommendMethod`/`QUESTIONS` to `packages/shared` when mobile onboarding
gets its next pass.

## 2026-07-27 — sign-out hardening (iOS "sign out does nothing / dies")

`stores/auth.ts` `signOut()` had two ways to leave the user stuck on a tapped
Sign Out:

1. **Unbounded push cleanup.** `unregisterThisDeviceToken()` is best-effort and
   its comment claimed it "never blocks sign-out", but it was `await`ed with no
   ceiling — and its iOS leg calls `messaging().getToken()`, which waits on the
   APNs registration. On an install where push was never granted that can stall
   rather than reject, so `supabase.auth.signOut()` never ran and the session
   stayed live. Now: an explicit `getPermissionsAsync()` short-circuit on iOS
   (nothing was ever registered, so there is nothing to drop), a
   `registerDeviceForRemoteMessages()` call before `getToken()` for parity with
   `lib/push.ts`, and the whole thing raced against `PUSH_CLEANUP_TIMEOUT_MS`
   (4s) via `withTimeout`. The reassign-reap on the next
   `POST /api/devices/register` remains the backstop for the cross-user
   `device_tokens` leak, so giving up early costs nothing.
2. **`signOut()` re-threw.** Every call site is `void signOut()` (settings,
   coach settings, `AppLock`, `BootErrorScreen`, the `Paywall`, `mfa-enroll`,
   `delete-account`), so a `supabase.auth.signOut` failure surfaced as an
   unhandled promise rejection *after* the local teardown had already run. It
   is now caught + `Sentry.captureException`'d; `signOut()` always resolves.
   `__tests__/stores/auth.test.ts` pins this (was asserting `.rejects`).

Investigation state (same day): the crash ALSO reproduces from the AppLock
(Face ID) sign-out button, which renders no `<Modal>` — so the
ActionSheet-dismissal hypothesis is RULED OUT. The user gets the TestFlight
"app crashed" dialog, i.e. a real process crash, not a hang. Verified by
reading RNFB 24's native `RNFBMessagingModule.m`: `getToken` on an
unregistered install REJECTS immediately (code `unregistered`) — it neither
crashes nor stalls, so the push-cleanup leg is likely innocent of the crash
(the timeout fix above is still correct hygiene for the granted-but-inflight
APNs case). Remaining candidates, none yet confirmed: the MMKV
`storage.remove(CACHE_KEY)` in `clearPersistedCache` (the ONLY native call in
the app that runs exclusively at sign-out; react-native-mmkv v4.3.1 Nitro),
the `queryClient.clear()`-while-tabs-still-mounted re-render, and the
react-native-screens unmount of the whole `(app)` Tabs tree on the
session→null `<Redirect>`. Sentry read access is unavailable from the dev box
(the `~/.sentryclirc` token is release-scoped only; issues API 403s). Next
step is the real crash log: device Settings → Privacy & Security → Analytics
& Improvements → Analytics Data → `Compound-*.ips`, or Xcode → Window →
Organizer → Crashes on the build Mac (the local `Compound-66.xcarchive`
symbolicates it).

## 2026-07-27 — sign-out crash: root-cause hunt + trap (continued from above)

Crash log obtained (iPad12,1, iOS 26.5.2, TestFlight build 66, SIGABRT):
faulting queue `expo.controller.errorRecoveryQueue` = expo-updates
ErrorRecovery re-raising an RCTFatal — i.e. a FATAL JS ERROR fires the
instant Sign Out is tapped, before the keychain wipe (user stays signed
in). The error's identity is still unknown because BOTH telemetry channels
turned out to be dead on locally-archived iOS builds:

1. **iOS Sentry: zero events since build 57** (Android 66 delivers fine;
   verified via the Sentry API — the only iOS events in 90d are release
   `1.0.0+57`). DSN is valid and matches the single active key. Native
   SentryCrash IS initialized (its terminate hook is in the crash log's
   frames), so capture happens but delivery doesn't. Cause not yet found.
2. **EAS Update: locally-archived builds have NO channel.** Channels are
   injected by EAS Build; for local `xcodebuild` archives the ONLY source is
   `updates.requestHeaders` in app.json (verified in
   `@expo/config-plugins` `getUpdatesRequestHeaders`), which was absent →
   builds ~58–66 bake no `expo-channel-name` → u.expo.dev serves them
   nothing → the 2026-07-13 OTA never reached any device. FIXED in app.json
   (`"requestHeaders": { "expo-channel-name": "production" }`) — takes
   effect from the next native build.

Countermeasure shipped (needs native build 67): **sign-out crash trap** —
`lib/signout-trap.ts` (armed only inside `signOut()`, `stores/auth.ts`)
replaces the RN global error handler for the sign-out window, reports the
fatal's name/message/stack + step breadcrumb (`push-cleanup` /
`supabase-signout` / `teardown`) to the new authed
`POST /api/mobile/diagnostic` (server logs it via `captureException`,
fingerprint `mobile-diagnostic:signout_fatal` — read with `wrangler tail`),
mirrors to Sentry, and SWALLOWS the fatal so sign-out completes. Disarm is
delayed 2s past teardown (the fatal arrives via a native callback just
after the JS teardown ran). Console.app on the Mac shows nothing for this
crash because the custom handler chain suppresses the default
uncaught-exception banner — don't burn time there again.

Next session: build 67 (native — also required for expo-iap), reproduce
sign-out on the iPad, read the trap report from `wrangler tail` (or Sentry
attachLogs). Then chase the iOS Sentry delivery gap separately.

## 2026-07-28 — sign-out crash ROOT CAUSE FOUND + FIXED

`Invariant Violation: new NativeEventEmitter() requires a non-null argument`,
thrown at module load through react-native core's deprecated
`PushNotificationIOS` lazy getter. The trigger: `unregisterThisDeviceToken`
(stores/auth.ts, added 2026-07-07) used `const { Platform } = await
import("react-native")`. A DYNAMIC import of the RN core namespace compiles
to Metro's `importAll`, which eagerly touches EVERY lazy getter on the
namespace — including `PushNotificationIOS`, whose extracted module runs
`new NativeEventEmitter(NativeModules.PushNotificationManager)` at require
time; that native pod is never linked in an Expo build → invariant → fatal
→ (build 66) expo-updates ErrorRecovery abort. Static named imports compile
to a single property read and never enumerate the namespace — which is why
every other file was fine and ONLY sign-out crashed, on EVERY iOS device,
from 2026-07-07 until now. Fix: static `import { Platform }` in
stores/auth.ts + lib/signout-trap.ts; repo swept for other
`import("react-native")` occurrences (none). **RULE: never dynamically
import `"react-native"` itself — dynamic-import specific native MODULES
(expo-*, RNFB) when needed, but RN core only via static named imports.**
The trap + beacons stay in for one release to confirm field health; server
route /api/mobile/diagnostic deployed to prod (main + consumer) 2026-07-28.

## 2026-07-28 — home-screen duplicate fetches (breadcrumb finding)

The build-67 Sentry breadcrumbs showed the launch fetches firing in ~3 waves
(mount, then once per `app.lifecycle foreground` event — iOS emits several
synthetic 'active' transitions during one launch/unlock): `/api/budget-method`
×3, `/api/pay-yourself-first/summary` ×3, `/api/mobile/dashboard` ×2. Root
cause: `useBudgetMethod`'s module-level foreground listener invalidated
`queryKeys.budgetMethod.settings` = `["budget-method"]` on EVERY 'active'
transition — and that key is the PREFIX of every other budget-method query,
so each transition refetched the whole mounted subtree. Fixed with two
guards: skip when `dataUpdatedAt` is within STALE_MS, and `exact: true` so
only the resolved-method settings refetch (a real method change swaps the
dashboard section, whose fresh mount fetches its own summary). The remaining
net-worth GET→POST→GET triple is by design (snapshot write + refresh), and
the single extra dashboard fetch right after the realtime socket connects is
unconfirmed but one request — left alone. Verify on the next build: the
launch breadcrumbs should show ONE wave.
