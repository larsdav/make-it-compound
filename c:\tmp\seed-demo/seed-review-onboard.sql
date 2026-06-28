INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, last_active_at, created_at)
     VALUES ('02511fbe-9a3c-46d8-a885-c28bc4314f88', 'New User', 'customer', 'active', NULL, '2026-06-26T14:30:39.269Z', '2026-06-26T14:30:39.269Z');
INSERT OR REPLACE INTO subscriptions (id, user_id, plan, status, current_period_ends_at)
     VALUES ('review-onboard-sub', '02511fbe-9a3c-46d8-a885-c28bc4314f88', 'monthly', 'active', '2026-07-26T14:30:39.269Z');
