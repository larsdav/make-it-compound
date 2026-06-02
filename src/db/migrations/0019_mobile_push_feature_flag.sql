-- Migration 0019 — seed the mobile_push_enabled feature flag.
-- Apply to: compound-core
--
-- The wiring in `lib/notifications.ts` calls `dispatchPushIfTokens` only
-- when this flag is enabled. Default OFF so production keeps behaving
-- exactly as before until you flip it on via `/admin/feature-flags`.
--
-- Apply to: compound-core
-- Run:
--   npx wrangler d1 execute compound-core --remote --file=src/db/migrations/0019_mobile_push_feature_flag.sql
--   npx wrangler d1 execute compound-core --env dev --remote --file=src/db/migrations/0019_mobile_push_feature_flag.sql
--
-- Pre-flight checklist before flipping to enabled = 1:
--   1. `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` is set on the main worker
--   2. Mobile app is calling /api/devices/register on launch + token rotation
--   3. apple-app-site-association + assetlinks.json are deployed with correct
--      bundle ID and SHA-256 fingerprint
--   4. Universal Links / App Links smoke-tested on a real device
--
-- The dispatcher is a no-op when no FCM credentials are set or no devices
-- are registered, so flipping the flag early is safe — it just won't do
-- anything until the rest of the stack is in place.

INSERT INTO feature_flags (key, enabled, description)
VALUES (
  'mobile_push_enabled',
  0,
  'Fan out new in-app notifications to FCM/APNs for registered devices. Off until mobile launch.'
)
ON CONFLICT(key) DO NOTHING;
